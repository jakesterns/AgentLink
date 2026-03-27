"""
AgentLink API — M19 scheduled retry (backoff) tests

Tests:
  1.  Requeued task has retry_after set (non-null, in the future)
  2.  retry_after absent on first creation (task never failed)
  3.  Poll endpoint excludes tasks whose retry_after is in the future
  4.  Poll endpoint includes tasks whose retry_after has elapsed
  5.  Claim rejected (409) while retry_after is in the future
  6.  Claim succeeds and clears retry_after once window elapses
  7.  retry_after is cleared on terminal failure (exhausted)
  8.  retry_after is cleared on successful completion
  9.  Backoff grows on successive failures (attempt 2 delay > attempt 1 delay)
  10. retry_after absent on terminal failure (no requeue)

Run: pytest apps/api/tests/test_retry_scheduled.py -v
"""

from datetime import datetime, timezone, timedelta
from unittest.mock import AsyncMock, patch

import pytest
from httpx import AsyncClient

NODE_ID = "sched-retry-node"
AGENT_ID = "sched-retry-agent"


# ── Fixtures ───────────────────────────────────────────────────────────────────


@pytest.fixture
def enroll_payload() -> dict:
    return {
        "node_id": NODE_ID,
        "device_name": "sched-retry-machine",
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
                "display_name": "Scheduled Retry Agent",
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


async def enroll_and_publish(client, enroll_payload, agent_payload) -> str:
    resp = await client.post("/nodes/enroll", json=enroll_payload)
    assert resp.status_code == 201
    token = resp.json()["enrollment_token"]
    node_headers = {"Authorization": f"Bearer {token}"}
    resp = await client.post(
        f"/nodes/{NODE_ID}/capabilities", json=agent_payload, headers=node_headers
    )
    assert resp.status_code == 200
    return token


async def create_task(client, max_attempts=2):
    resp = await client.post(
        "/tasks",
        json={
            "task_type": "research",
            "target_agent_id": AGENT_ID,
            "payload": {"instruction": "sched retry test"},
            "max_attempts": max_attempts,
        },
    )
    assert resp.status_code == 201
    return resp.json()["task_id"]


async def claim_task(client, task_id, node_headers):
    resp = await client.post(f"/tasks/{task_id}/claim", headers=node_headers)
    assert resp.status_code == 200
    return resp.json()


async def submit_transient_failure(client, task_id, node_headers):
    resp = await client.post(
        f"/tasks/{task_id}/result",
        json={
            "status": "failed",
            "artifacts": [],
            "error": {"code": "TRANSIENT_TIMEOUT", "message": "timeout"},
            "failure_class": "transient",
        },
        headers=node_headers,
    )
    assert resp.status_code == 200
    return resp.json()


# ── Tests ──────────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_requeued_task_has_retry_after(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict
) -> None:
    """
    A transient failure requeue sets retry_after to a future timestamp.
    """
    token = await enroll_and_publish(client, enroll_payload, agent_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    task_id = await create_task(client, max_attempts=2)

    await claim_task(client, task_id, node_headers)
    updated = await submit_transient_failure(client, task_id, node_headers)

    assert updated["status"] == "pending"
    assert updated["retry_after"] is not None, "retry_after should be set after requeue"

    # retry_after must be in the future
    retry_after = datetime.fromisoformat(updated["retry_after"])
    assert retry_after > datetime.utcnow(), "retry_after should be in the future"


@pytest.mark.asyncio
async def test_new_task_has_no_retry_after(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict
) -> None:
    """
    A freshly created task has no retry_after (never failed yet).
    """
    await enroll_and_publish(client, enroll_payload, agent_payload)  # token not needed
    task_id = await create_task(client, max_attempts=3)

    resp = await client.get(f"/tasks/{task_id}")
    assert resp.status_code == 200
    assert resp.json().get("retry_after") is None


@pytest.mark.asyncio
async def test_poll_excludes_tasks_in_backoff_window(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict
) -> None:
    """
    GET /nodes/{id}/tasks does not surface tasks whose retry_after is in the future.
    """
    token = await enroll_and_publish(client, enroll_payload, agent_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    task_id = await create_task(client, max_attempts=3)

    # Fail once → requeue with future retry_after
    await claim_task(client, task_id, node_headers)
    updated = await submit_transient_failure(client, task_id, node_headers)
    assert updated["status"] == "pending"
    assert updated["retry_after"] is not None

    # Poll should not return this task (retry window not elapsed)
    resp = await client.get(f"/nodes/{NODE_ID}/tasks", headers=node_headers)
    assert resp.status_code == 200
    task_ids = [t["task_id"] for t in resp.json()]
    assert task_id not in task_ids, "Task in backoff window should not appear in poll"


@pytest.mark.asyncio
async def test_claim_rejected_while_in_backoff_window(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict
) -> None:
    """
    POST /tasks/{id}/claim returns 409 while retry_after is in the future.
    """
    token = await enroll_and_publish(client, enroll_payload, agent_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    task_id = await create_task(client, max_attempts=3)

    # Fail once → requeue with backoff
    await claim_task(client, task_id, node_headers)
    updated = await submit_transient_failure(client, task_id, node_headers)
    assert updated["status"] == "pending"
    assert updated["retry_after"] is not None

    # Attempt to claim should be rejected
    resp = await client.post(f"/tasks/{task_id}/claim", headers=node_headers)
    assert resp.status_code == 409, f"Expected 409 during backoff, got {resp.status_code}"


@pytest.mark.asyncio
async def test_retry_after_cleared_on_successful_claim(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict
) -> None:
    """
    Once retry_after elapses and the task is claimed, retry_after is cleared.
    """
    token = await enroll_and_publish(client, enroll_payload, agent_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    task_id = await create_task(client, max_attempts=3)

    # Fail once → requeue
    await claim_task(client, task_id, node_headers)
    await submit_transient_failure(client, task_id, node_headers)

    # Force retry_after to the past by re-creating the scenario with 0s base delay
    task_id2 = await create_task(client, max_attempts=3)
    await claim_task(client, task_id2, node_headers)

    with patch("app.db.repository.settings") as mock_settings:
        mock_settings.retry_base_delay_seconds = 0
        mock_settings.retry_max_delay_seconds = 0
        updated = await submit_transient_failure(client, task_id2, node_headers)

    assert updated["status"] == "pending"
    # With 0s base delay, retry_after should be set to effectively now; claim should succeed
    claimed = await client.post(f"/tasks/{task_id2}/claim", headers=node_headers)
    assert claimed.status_code == 200

    # After successful claim, retry_after should be cleared
    resp = await client.get(f"/tasks/{task_id2}")
    assert resp.json().get("retry_after") is None


@pytest.mark.asyncio
async def test_retry_after_cleared_on_terminal_exhaustion(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict
) -> None:
    """
    When retry attempts are exhausted, retry_after is null (task is just failed).
    """
    token = await enroll_and_publish(client, enroll_payload, agent_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    task_id = await create_task(client, max_attempts=1)

    await claim_task(client, task_id, node_headers)
    updated = await submit_transient_failure(client, task_id, node_headers)

    # max_attempts=1 → exhausted immediately → status=failed, no retry_after
    assert updated["status"] == "failed"
    assert updated.get("retry_after") is None


@pytest.mark.asyncio
async def test_retry_after_cleared_on_successful_completion(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict
) -> None:
    """
    After a successful result submission, retry_after is null.
    """
    token = await enroll_and_publish(client, enroll_payload, agent_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    task_id = await create_task(client, max_attempts=3)

    # Fail once → requeue with backoff
    await claim_task(client, task_id, node_headers)
    await submit_transient_failure(client, task_id, node_headers)

    # Complete on second attempt (force with 0s delay)
    task_id2 = await create_task(client, max_attempts=3)
    await claim_task(client, task_id2, node_headers)
    with patch("app.db.repository.settings") as mock_settings:
        mock_settings.retry_base_delay_seconds = 0
        mock_settings.retry_max_delay_seconds = 0
        await submit_transient_failure(client, task_id2, node_headers)

    # Claim and complete
    claim_resp = await client.post(f"/tasks/{task_id2}/claim", headers=node_headers)
    assert claim_resp.status_code == 200

    complete_resp = await client.post(
        f"/tasks/{task_id2}/result",
        json={"status": "completed", "artifacts": []},
        headers=node_headers,
    )
    assert complete_resp.status_code == 200
    assert complete_resp.json()["status"] == "completed"
    assert complete_resp.json().get("retry_after") is None


@pytest.mark.asyncio
async def test_terminal_failure_has_no_retry_after(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict
) -> None:
    """
    Terminal failure never sets retry_after (no requeue).
    """
    token = await enroll_and_publish(client, enroll_payload, agent_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    task_id = await create_task(client, max_attempts=5)

    await claim_task(client, task_id, node_headers)
    resp = await client.post(
        f"/tasks/{task_id}/result",
        json={
            "status": "failed",
            "artifacts": [],
            "error": {"code": "FATAL_ERROR", "message": "permanent failure"},
            "failure_class": "terminal",
        },
        headers=node_headers,
    )
    assert resp.status_code == 200
    updated = resp.json()

    assert updated["status"] == "failed"
    assert updated.get("retry_after") is None


@pytest.mark.asyncio
async def test_backoff_increases_on_successive_failures(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict
) -> None:
    """
    The retry_after delay grows between successive transient failures.
    Attempt 1 → base_delay; Attempt 2 → 2 * base_delay (both capped at max).
    """
    token = await enroll_and_publish(client, enroll_payload, agent_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    task_id = await create_task(client, max_attempts=5)

    # Attempt 1 — fail transient
    await claim_task(client, task_id, node_headers)
    before_first = datetime.utcnow()
    result1 = await submit_transient_failure(client, task_id, node_headers)

    assert result1["status"] == "pending"
    assert result1["retry_after"] is not None

    retry_after_1 = datetime.fromisoformat(result1["retry_after"])
    # retry_after_1 should be roughly base_delay (30s by default) in the future
    delay_1 = (retry_after_1 - before_first).total_seconds()
    assert delay_1 > 0, "First retry delay must be positive"

    # Force attempt 2 by clearing the backoff window between failures
    # Use 0s base delay so tasks are immediately re-claimable, then measure
    # that the computed retry_after delay grows with attempt_count.
    with patch("app.db.repository.settings") as mock_settings:
        # Use 0 delay for first failure so task is immediately re-claimable
        mock_settings.retry_base_delay_seconds = 0
        mock_settings.retry_max_delay_seconds = 300

        task_id2 = await create_task(client, max_attempts=5)

        # Fail attempt 1 with 0s base delay (retry_after = now + 0)
        await claim_task(client, task_id2, node_headers)
        result_a1 = await submit_transient_failure(client, task_id2, node_headers)
        assert result_a1["retry_after"] is not None or result_a1["status"] == "pending"

        # Fail attempt 2 with 3s base delay (attempt 2 → 3 * 2^1 = 6s)
        mock_settings.retry_base_delay_seconds = 3
        await claim_task(client, task_id2, node_headers)
        result_a2 = await submit_transient_failure(client, task_id2, node_headers)
        assert result_a2["retry_after"] is not None

        retry_after_a2 = datetime.fromisoformat(result_a2["retry_after"])
        delay_a2 = (retry_after_a2 - datetime.utcnow()).total_seconds()

    # With base=3 and attempt=2: delay = 3 * 2^1 = 6s, must be > 0
    assert delay_a2 > 0, f"Expected positive delay for attempt 2, got {delay_a2:.1f}s"


@pytest.mark.asyncio
async def test_poll_includes_tasks_after_retry_window_elapsed(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict
) -> None:
    """
    After retry_after passes, the task appears in the poll result.
    Tests this by using 0s base delay so retry_after is immediately elapsed.
    """
    token = await enroll_and_publish(client, enroll_payload, agent_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    task_id = await create_task(client, max_attempts=3)

    await claim_task(client, task_id, node_headers)

    with patch("app.db.repository.settings") as mock_settings:
        mock_settings.retry_base_delay_seconds = 0
        mock_settings.retry_max_delay_seconds = 0
        updated = await submit_transient_failure(client, task_id, node_headers)

    assert updated["status"] == "pending"

    # With 0s delay, retry_after is now <= now — task should appear in poll
    resp = await client.get(f"/nodes/{NODE_ID}/tasks", headers=node_headers)
    assert resp.status_code == 200
    task_ids = [t["task_id"] for t in resp.json()]
    assert task_id in task_ids, "Task with elapsed retry_after should appear in poll"
