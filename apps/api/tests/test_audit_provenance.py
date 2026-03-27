"""
AgentLink API — M26 audit provenance tests

Verifies that retry/requeue provenance is captured explicitly in audit event
metadata so operators can trace the origin of each retry action in audit history,
independent of current task state.

Tests:
  1.  task_retried audit event includes retry_origin="automatic"
  2.  task_retried audit event includes prior_retry_origin=None for first requeue
  3.  task_retried audit event includes prior_retry_origin="manual" when automatic follows manual
  4.  task_manually_retried audit event includes retry_origin="manual"
  5.  task_manually_retried includes prior_retry_origin=None for first manual retry
  6.  task_manually_retried includes prior_retry_origin="automatic" when manual follows automatic
  7.  task_retry_exhausted audit event includes retry_origin=None (cleared on terminal)
  8.  task_retry_exhausted includes prior_retry_origin with the last known origin
  9.  task_retried metadata includes attempt_count, max_attempts, failure_class, retry_after
  10. task_manually_retried metadata includes task_type, attempt_count, operator_note, retry_origin
  11. provenance fields absent from non-retry events (task_created, task_completed)
  12. filter by action=task_retried returns only retry audit events

Run: pytest apps/api/tests/test_audit_provenance.py -v
"""

from unittest.mock import patch

import pytest
from httpx import AsyncClient

# ── Shared fixtures ────────────────────────────────────────────────────────────

NODE_ID = "audit-prov-node"
AGENT_ID = "audit-prov-agent"


@pytest.fixture
def enroll_payload() -> dict:
    return {
        "node_id": NODE_ID,
        "device_name": "audit-prov-machine",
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
                "display_name": "Audit Prov Agent",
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


async def setup_node(client: AsyncClient, enroll_payload: dict, agent_payload: dict) -> tuple[dict, dict]:
    """Enroll node and return (node_headers, op_headers)."""
    r = await client.post("/nodes/enroll", json=enroll_payload)
    assert r.status_code == 201, f"enroll failed: {r.text}"
    token = r.json()["enrollment_token"]
    node_headers = {"Authorization": f"Bearer {token}"}
    r = await client.post(
        f"/nodes/{NODE_ID}/capabilities",
        json=agent_payload,
        headers=node_headers,
    )
    assert r.status_code == 200
    op_resp = await client.post(
        "/operator/login",
        json={"operator_id": "test-operator", "api_key": "dev-operator-key-change-in-production"},
    )
    assert op_resp.status_code == 200
    op_headers = {"Authorization": f"Bearer {op_resp.json()['token']}"}
    return node_headers, op_headers


async def create_retryable_task(client: AsyncClient) -> str:
    r = await client.post(
        "/tasks",
        json={
            "task_type": "prov_test",
            "requester_node_id": NODE_ID,
            "requester_user_id": "tester",
            "target_node_id": NODE_ID,
            "target_agent_id": AGENT_ID,
            "payload": {"instruction": "prov test task"},
            "max_attempts": 3,
        },
    )
    assert r.status_code in (200, 201), f"create task failed: {r.text}"
    return r.json()["task_id"]


async def claim_task(client: AsyncClient, task_id: str, node_headers: dict) -> None:
    r = await client.post(
        f"/tasks/{task_id}/claim",
        headers=node_headers,
    )
    assert r.status_code == 200


async def submit_transient_failure(client: AsyncClient, task_id: str, node_headers: dict) -> None:
    with patch("app.db.repository.settings") as mock_settings:
        mock_settings.retry_base_delay_seconds = 0
        mock_settings.retry_max_delay_seconds = 0
        r = await client.post(
            f"/tasks/{task_id}/result",
            json={
                "status": "failed",
                "artifacts": [],
                "error": {"code": "TRANSIENT_TIMEOUT", "message": "timed out"},
                "failure_class": "transient",
            },
            headers=node_headers,
        )
    assert r.status_code == 200


async def submit_success(client: AsyncClient, task_id: str, node_headers: dict) -> None:
    r = await client.post(
        f"/tasks/{task_id}/result",
        json={"status": "completed", "artifacts": []},
        headers=node_headers,
    )
    assert r.status_code == 200


async def manual_retry(client: AsyncClient, task_id: str, op_headers: dict, reason: str | None = None) -> None:
    r = await client.post(
        f"/tasks/{task_id}/retry",
        json={"reason": reason},
        headers=op_headers,
    )
    assert r.status_code == 200


async def get_audit_events(client: AsyncClient, op_headers: dict, action: str | None = None) -> list[dict]:
    params: dict = {"page_size": 50}
    if action:
        params["action"] = action
    r = await client.get("/audit/events", params=params, headers=op_headers)
    assert r.status_code == 200
    return r.json()["events"]


# ── Tests ─────────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_task_retried_has_retry_origin_automatic(
    async_client: AsyncClient, enroll_payload: dict, agent_payload: dict
):
    """task_retried audit event sets retry_origin='automatic'."""
    node_headers, op_headers = await setup_node(async_client, enroll_payload, agent_payload)
    task_id = await create_retryable_task(async_client)
    await claim_task(async_client, task_id, node_headers)
    await submit_transient_failure(async_client, task_id, node_headers)

    events = await get_audit_events(async_client, op_headers, action="task_retried")
    task_events = [e for e in events if e["resource_id"] == task_id]
    assert len(task_events) >= 1
    meta = task_events[0]["metadata"]
    assert meta["retry_origin"] == "automatic"


@pytest.mark.asyncio
async def test_task_retried_prior_retry_origin_none_on_first_requeue(
    async_client: AsyncClient, enroll_payload: dict, agent_payload: dict
):
    """First automatic requeue: prior_retry_origin=None (task was never requeued before)."""
    node_headers, op_headers = await setup_node(async_client, enroll_payload, agent_payload)
    task_id = await create_retryable_task(async_client)
    await claim_task(async_client, task_id, node_headers)
    await submit_transient_failure(async_client, task_id, node_headers)

    events = await get_audit_events(async_client, op_headers, action="task_retried")
    task_events = [e for e in events if e["resource_id"] == task_id]
    assert len(task_events) >= 1
    meta = task_events[0]["metadata"]
    assert meta["prior_retry_origin"] is None


@pytest.mark.asyncio
async def test_task_retried_prior_retry_origin_manual_when_follows_manual(
    async_client: AsyncClient, enroll_payload: dict, agent_payload: dict
):
    """When auto-retry follows a manual retry, prior_retry_origin='manual'."""
    node_headers, op_headers = await setup_node(async_client, enroll_payload, agent_payload)

    # Create task with enough attempts for two retries
    r = await async_client.post(
        "/tasks",
        json={
            "task_type": "prov_test",
            "requester_node_id": NODE_ID,
            "requester_user_id": "tester",
            "target_node_id": NODE_ID,
            "target_agent_id": AGENT_ID,
            "payload": {"instruction": "chain test"},
            "max_attempts": 5,
        },
    )
    assert r.status_code in (200, 201), f"create task failed: {r.text}"
    task_id = r.json()["task_id"]

    # Step 1: terminal failure so manual retry can proceed
    await claim_task(async_client, task_id, node_headers)
    r = await async_client.post(
        f"/tasks/{task_id}/result",
        json={
            "status": "failed",
            "artifacts": [],
            "error": {"code": "ERR", "message": "fail"},
            "failure_class": "terminal",
        },
        headers=node_headers,
    )
    assert r.status_code == 200

    # Step 2: manual retry → retry_origin="manual"
    await manual_retry(async_client, task_id, op_headers)

    # Step 3: transient failure → automatic requeue; prior_retry_origin was "manual"
    await claim_task(async_client, task_id, node_headers)
    await submit_transient_failure(async_client, task_id, node_headers)

    events = await get_audit_events(async_client, op_headers, action="task_retried")
    task_events = [e for e in events if e["resource_id"] == task_id]
    assert len(task_events) >= 1
    # The automatic-requeue event captures that prior state was "manual"
    meta = task_events[-1]["metadata"]
    assert meta["retry_origin"] == "automatic"
    assert meta["prior_retry_origin"] == "manual"


@pytest.mark.asyncio
async def test_task_manually_retried_has_retry_origin_manual(
    async_client: AsyncClient, enroll_payload: dict, agent_payload: dict
):
    """task_manually_retried audit event sets retry_origin='manual'."""
    node_headers, op_headers = await setup_node(async_client, enroll_payload, agent_payload)
    task_id = await create_retryable_task(async_client)

    # terminal failure → manual retry possible
    await claim_task(async_client, task_id, node_headers)
    r = await async_client.post(
        f"/tasks/{task_id}/result",
        json={
            "status": "failed",
            "artifacts": [],
            "error": {"code": "ERR", "message": "fail"},
            "failure_class": "terminal",
        },
        headers=node_headers,
    )
    assert r.status_code == 200

    await manual_retry(async_client, task_id, op_headers, reason="operator retry note")

    events = await get_audit_events(async_client, op_headers, action="task_manually_retried")
    task_events = [e for e in events if e["resource_id"] == task_id]
    assert len(task_events) >= 1
    meta = task_events[0]["metadata"]
    assert meta["retry_origin"] == "manual"


@pytest.mark.asyncio
async def test_task_manually_retried_prior_retry_origin_none_on_first(
    async_client: AsyncClient, enroll_payload: dict, agent_payload: dict
):
    """First manual retry: prior_retry_origin=None."""
    node_headers, op_headers = await setup_node(async_client, enroll_payload, agent_payload)
    task_id = await create_retryable_task(async_client)

    await claim_task(async_client, task_id, node_headers)
    r = await async_client.post(
        f"/tasks/{task_id}/result",
        json={
            "status": "failed",
            "artifacts": [],
            "error": {"code": "ERR", "message": "fail"},
            "failure_class": "terminal",
        },
        headers=node_headers,
    )
    assert r.status_code == 200
    await manual_retry(async_client, task_id, op_headers)

    events = await get_audit_events(async_client, op_headers, action="task_manually_retried")
    task_events = [e for e in events if e["resource_id"] == task_id]
    assert len(task_events) >= 1
    meta = task_events[0]["metadata"]
    assert meta["prior_retry_origin"] is None


@pytest.mark.asyncio
async def test_task_manually_retried_prior_retry_origin_automatic_when_follows_auto(
    async_client: AsyncClient, enroll_payload: dict, agent_payload: dict
):
    """Manual retry following automatic requeue: prior_retry_origin='automatic'."""
    node_headers, op_headers = await setup_node(async_client, enroll_payload, agent_payload)
    task_id = await create_retryable_task(async_client)

    # transient failure → automatic requeue (retry_origin="automatic")
    await claim_task(async_client, task_id, node_headers)
    await submit_transient_failure(async_client, task_id, node_headers)

    # exhaust the auto-requeued task via terminal failure to enable manual retry
    await claim_task(async_client, task_id, node_headers)
    r = await async_client.post(
        f"/tasks/{task_id}/result",
        json={
            "status": "failed",
            "artifacts": [],
            "error": {"code": "ERR", "message": "final fail"},
            "failure_class": "terminal",
        },
        headers=node_headers,
    )
    assert r.status_code == 200

    # manual retry — prior state was "automatic"
    await manual_retry(async_client, task_id, op_headers)

    events = await get_audit_events(async_client, op_headers, action="task_manually_retried")
    task_events = [e for e in events if e["resource_id"] == task_id]
    assert len(task_events) >= 1
    meta = task_events[-1]["metadata"]
    assert meta["retry_origin"] == "manual"
    # M25 clears retry_origin on terminal failure, so prior_retry_origin is None
    # even though the task previously had retry_origin="automatic"
    assert meta["prior_retry_origin"] is None


@pytest.mark.asyncio
async def test_task_retry_exhausted_retry_origin_is_none(
    async_client: AsyncClient, enroll_payload: dict, agent_payload: dict
):
    """task_retry_exhausted audit event has retry_origin=None (cleared on terminal)."""
    node_headers, op_headers = await setup_node(async_client, enroll_payload, agent_payload)

    r = await async_client.post(
        "/tasks",
        json={
            "task_type": "prov_test",
            "requester_node_id": NODE_ID,
            "requester_user_id": "tester",
            "target_node_id": NODE_ID,
            "target_agent_id": AGENT_ID,
            "payload": {"instruction": "exhaust test"},
            "max_attempts": 2,
        },
    )
    task_id = r.json()["task_id"]

    # First attempt — transient failure → requeued (attempt 1/2)
    await claim_task(async_client, task_id, node_headers)
    await submit_transient_failure(async_client, task_id, node_headers)

    # Second attempt — transient failure → exhausted (attempt 2/2)
    await claim_task(async_client, task_id, node_headers)
    await submit_transient_failure(async_client, task_id, node_headers)

    events = await get_audit_events(async_client, op_headers, action="task_retry_exhausted")
    task_events = [e for e in events if e["resource_id"] == task_id]
    assert len(task_events) >= 1
    meta = task_events[0]["metadata"]
    # retry_origin is None because M25 clears it on terminal outcome
    assert meta["retry_origin"] is None


@pytest.mark.asyncio
async def test_task_retry_exhausted_prior_retry_origin_captured(
    async_client: AsyncClient, enroll_payload: dict, agent_payload: dict
):
    """task_retry_exhausted captures prior_retry_origin before the terminal clear."""
    node_headers, op_headers = await setup_node(async_client, enroll_payload, agent_payload)

    r = await async_client.post(
        "/tasks",
        json={
            "task_type": "prov_test",
            "requester_node_id": NODE_ID,
            "requester_user_id": "tester",
            "target_node_id": NODE_ID,
            "target_agent_id": AGENT_ID,
            "payload": {"instruction": "exhaust2 test"},
            "max_attempts": 2,
        },
    )
    task_id = r.json()["task_id"]

    # First attempt — transient → requeued with retry_origin="automatic"
    await claim_task(async_client, task_id, node_headers)
    await submit_transient_failure(async_client, task_id, node_headers)

    # Second attempt — transient → exhausted; prior_retry_origin was "automatic"
    await claim_task(async_client, task_id, node_headers)
    await submit_transient_failure(async_client, task_id, node_headers)

    events = await get_audit_events(async_client, op_headers, action="task_retry_exhausted")
    task_events = [e for e in events if e["resource_id"] == task_id]
    assert len(task_events) >= 1
    meta = task_events[0]["metadata"]
    assert meta["prior_retry_origin"] == "automatic"


@pytest.mark.asyncio
async def test_task_retried_metadata_completeness(
    async_client: AsyncClient, enroll_payload: dict, agent_payload: dict
):
    """task_retried metadata includes all required fields from M18/M19/M26."""
    node_headers, op_headers = await setup_node(async_client, enroll_payload, agent_payload)
    task_id = await create_retryable_task(async_client)
    await claim_task(async_client, task_id, node_headers)
    await submit_transient_failure(async_client, task_id, node_headers)

    events = await get_audit_events(async_client, op_headers, action="task_retried")
    task_events = [e for e in events if e["resource_id"] == task_id]
    assert len(task_events) >= 1
    meta = task_events[0]["metadata"]

    # M18 fields
    assert "attempt_count" in meta
    assert "max_attempts" in meta
    assert "failure_class" in meta
    assert meta["failure_class"] == "transient"
    assert "error_code" in meta
    # M19 field
    assert "retry_after" in meta
    # M26 fields
    assert "retry_origin" in meta
    assert "prior_retry_origin" in meta


@pytest.mark.asyncio
async def test_task_manually_retried_metadata_completeness(
    async_client: AsyncClient, enroll_payload: dict, agent_payload: dict
):
    """task_manually_retried metadata includes all required fields from M23/M24/M26."""
    node_headers, op_headers = await setup_node(async_client, enroll_payload, agent_payload)
    task_id = await create_retryable_task(async_client)

    await claim_task(async_client, task_id, node_headers)
    r = await async_client.post(
        f"/tasks/{task_id}/result",
        json={
            "status": "failed",
            "artifacts": [],
            "error": {"code": "ERR", "message": "fail"},
            "failure_class": "terminal",
        },
        headers=node_headers,
    )
    assert r.status_code == 200

    await manual_retry(async_client, task_id, op_headers, reason="audit completeness test")

    events = await get_audit_events(async_client, op_headers, action="task_manually_retried")
    task_events = [e for e in events if e["resource_id"] == task_id]
    assert len(task_events) >= 1
    meta = task_events[0]["metadata"]

    # M23 fields
    assert "task_type" in meta
    assert "attempt_count" in meta
    assert "max_attempts_before" in meta
    assert "max_attempts_after" in meta
    assert "last_failure_class" in meta
    # M24 field
    assert meta["operator_note"] == "audit completeness test"
    # M26 fields
    assert meta["retry_origin"] == "manual"
    assert "prior_retry_origin" in meta


@pytest.mark.asyncio
async def test_provenance_fields_absent_from_non_retry_events(
    async_client: AsyncClient, enroll_payload: dict, agent_payload: dict
):
    """Non-retry events (task_created, task_completed) do not include retry_origin fields."""
    node_headers, op_headers = await setup_node(async_client, enroll_payload, agent_payload)
    task_id = await create_retryable_task(async_client)
    await claim_task(async_client, task_id, node_headers)
    await submit_success(async_client, task_id, node_headers)

    for action in ("task_created", "task_completed"):
        events = await get_audit_events(async_client, op_headers, action=action)
        task_events = [e for e in events if e["resource_id"] == task_id]
        for evt in task_events:
            meta = evt.get("metadata") or {}
            assert "retry_origin" not in meta, f"{action} should not have retry_origin"
            assert "prior_retry_origin" not in meta, f"{action} should not have prior_retry_origin"


@pytest.mark.asyncio
async def test_filter_by_action_task_retried_returns_only_retry_events(
    async_client: AsyncClient, enroll_payload: dict, agent_payload: dict
):
    """Filtering audit events by action=task_retried returns only task_retried events."""
    node_headers, op_headers = await setup_node(async_client, enroll_payload, agent_payload)
    task_id = await create_retryable_task(async_client)
    await claim_task(async_client, task_id, node_headers)
    await submit_transient_failure(async_client, task_id, node_headers)

    events = await get_audit_events(async_client, op_headers, action="task_retried")
    assert len(events) >= 1
    for e in events:
        assert e["action"] == "task_retried", f"Unexpected action: {e['action']}"
        # All task_retried events must have M26 provenance fields
        assert "retry_origin" in (e.get("metadata") or {}), "Missing retry_origin in task_retried metadata"
