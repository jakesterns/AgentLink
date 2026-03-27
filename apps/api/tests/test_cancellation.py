"""
AgentLink API — cancellation lifecycle tests (Milestone 10)

Tests the full cancellation lifecycle:
  Queued cancellation:
    1. Cancelling a pending task → cancelled immediately
    2. Cancelling a pending_approval task → cancelled immediately
    3. Cancelling a completed/failed task returns 409

  In-flight cancellation (executing → cancel_requested):
    4. Cancelling an executing task → cancel_requested (not direct cancelled)
    5. cancel_requested task emits task_cancel_requested audit event
    6. Node submits cancelled result from cancel_requested → cancelled
    7. Node submits completed result from cancel_requested (race) → completed
    8. Node submits failed result from cancel_requested (race) → failed
    9. Cancelled result from executing state is rejected (must be cancel_requested first)
   10. Node cannot claim a cancel_requested task (not in pending state)

Run: pytest apps/api/tests/ -v
"""

import pytest
from httpx import AsyncClient
from unittest.mock import AsyncMock, patch

# ── Constants ──────────────────────────────────────────────────────────────────

# ── Fixtures ───────────────────────────────────────────────────────────────────

NODE_ID = "cancel-test-node"


@pytest.fixture
def enroll_payload() -> dict:
    return {
        "node_id": NODE_ID,
        "device_name": "cancel-machine",
        "platform": "linux",
        "hardware_profile": {},
        "version": "0.1.0",
        "public_key": "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAtest\n-----END PUBLIC KEY-----",
    }


@pytest.fixture
def open_caps() -> dict:
    return {
        "capabilities": [],
        "agents": [
            {
                "agent_id": "cancel-open-agent",
                "node_id": NODE_ID,
                "display_name": "Cancel Test Agent",
                "runtime_type": "generic_rest",
                "capabilities": [],
                "input_modes": ["text"],
                "output_modes": ["text"],
                "supported_task_categories": ["summarise"],
                "requires_approval": False,
                "status": "available",
            }
        ],
        "published_at": "2026-01-01T00:00:00Z",
    }


@pytest.fixture
def task_payload() -> dict:
    return {
        "task_type": "summarise",
        "payload": {"instruction": "Summarise this document."},
        "priority": 5,
        "privacy_class": "internal",
        "requester_user_id": "user-1",
    }


async def enroll_and_get_token(client: AsyncClient, payload: dict, caps: dict | None = None) -> str:
    """Helper: enroll a node, optionally publish capabilities, and return its JWT."""
    resp = await client.post("/nodes/enroll", json=payload)
    assert resp.status_code == 201, resp.text
    token = resp.json()["enrollment_token"]
    if caps is not None:
        node_headers = {"Authorization": f"Bearer {token}"}
        cap_resp = await client.post(
            f"/nodes/{payload['node_id']}/capabilities",
            json=caps,
            headers=node_headers,
        )
        assert cap_resp.status_code == 200, cap_resp.text
    return token


async def get_operator_token(client: AsyncClient) -> str:
    """Helper: get operator JWT."""
    resp = await client.post(
        "/operator/login",
        json={"operator_id": "test-operator", "api_key": "dev-operator-key-change-in-production"},
    )
    assert resp.status_code == 200, resp.text
    return resp.json()["token"]


async def create_pending_task(client: AsyncClient, task_payload: dict) -> str:
    """Helper: create a task that lands in pending (agent does not require approval)."""
    resp = await client.post("/tasks", json=task_payload)
    assert resp.status_code == 201, resp.text
    data = resp.json()
    # May land in pending or pending_approval depending on agent; in tests with no agents → pending
    return data["task_id"]


async def claim_task(client: AsyncClient, task_id: str, node_token: str) -> None:
    resp = await client.post(
        f"/tasks/{task_id}/claim",
        headers={"Authorization": f"Bearer {node_token}"},
    )
    assert resp.status_code == 200, resp.text


# ── Queued cancellation tests ──────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_cancel_pending_task(client: AsyncClient, enroll_payload, open_caps, task_payload):
    """Cancelling a pending task sets it to cancelled immediately."""
    await enroll_and_get_token(client, enroll_payload, open_caps)
    op_headers = {"Authorization": f"Bearer {await get_operator_token(client)}"}

    resp = await client.post("/tasks", json=task_payload)
    assert resp.status_code == 201
    task_id = resp.json()["task_id"]
    assert resp.json()["status"] == "pending"

    cancel_resp = await client.post(
        f"/tasks/{task_id}/cancel",
        json={},
        headers=op_headers,
    )
    assert cancel_resp.status_code == 200, cancel_resp.text
    assert cancel_resp.json()["status"] == "cancelled"


@pytest.mark.asyncio
async def test_cancel_pending_approval_task(client: AsyncClient, enroll_payload, open_caps):
    """Cancelling a pending_approval task sets it to cancelled immediately."""
    await enroll_and_get_token(client, enroll_payload, open_caps)
    op_headers = {"Authorization": f"Bearer {await get_operator_token(client)}"}

    # Force requires_approval by creating a task whose agent requires it (patch policy)
    with patch("app.routers.tasks.evaluate_policy") as mock_policy:
        from app.models.task import PolicyDecision
        from app.models.enums import PolicyEffect
        mock_policy.return_value = PolicyDecision(
            policy_id="test",
            rule_id="TEST",
            effect=PolicyEffect.require_approval,
            reason="test approval",
        )
        resp = await client.post(
            "/tasks",
            json={
                "task_type": "summarise",
                "payload": {"instruction": "test"},
                "priority": 3,
                "privacy_class": "internal",
                "requester_user_id": "user-1",
            },
        )
    assert resp.status_code == 201
    task_id = resp.json()["task_id"]
    assert resp.json()["status"] == "pending_approval"

    cancel_resp = await client.post(
        f"/tasks/{task_id}/cancel",
        json={},
        headers=op_headers,
    )
    assert cancel_resp.status_code == 200, cancel_resp.text
    assert cancel_resp.json()["status"] == "cancelled"


@pytest.mark.asyncio
async def test_cancel_terminal_task_returns_409(client: AsyncClient, enroll_payload, open_caps, task_payload):
    """Cancelling a completed task returns 409 (terminal state)."""
    node_token = await enroll_and_get_token(client, enroll_payload, open_caps)
    op_headers = {"Authorization": f"Bearer {await get_operator_token(client)}"}

    resp = await client.post("/tasks", json=task_payload)
    assert resp.status_code == 201
    task_id = resp.json()["task_id"]

    await claim_task(client, task_id, node_token)

    result_resp = await client.post(
        f"/tasks/{task_id}/result",
        json={"status": "completed", "artifacts": [], "error": None},
        headers={"Authorization": f"Bearer {node_token}"},
    )
    assert result_resp.status_code == 200

    cancel_resp = await client.post(
        f"/tasks/{task_id}/cancel",
        json={},
        headers=op_headers,
    )
    assert cancel_resp.status_code == 409


# ── In-flight cancellation tests ──────────────────────────────────────────────


@pytest.mark.asyncio
async def test_cancel_executing_task_sets_cancel_requested(
    client: AsyncClient, enroll_payload, open_caps, task_payload
):
    """Cancelling an executing task moves it to cancel_requested (not direct cancelled)."""
    node_token = await enroll_and_get_token(client, enroll_payload, open_caps)
    op_headers = {"Authorization": f"Bearer {await get_operator_token(client)}"}

    resp = await client.post("/tasks", json=task_payload)
    assert resp.status_code == 201
    task_id = resp.json()["task_id"]

    await claim_task(client, task_id, node_token)

    # Verify it's now executing
    get_resp = await client.get(
        f"/tasks/{task_id}",
        headers={"Authorization": f"Bearer {node_token}"},
    )
    assert get_resp.json()["status"] == "executing"

    cancel_resp = await client.post(
        f"/tasks/{task_id}/cancel",
        json={},
        headers=op_headers,
    )
    assert cancel_resp.status_code == 200, cancel_resp.text
    assert cancel_resp.json()["status"] == "cancel_requested"


@pytest.mark.asyncio
async def test_cancel_executing_emits_cancel_requested_audit(
    client: AsyncClient, enroll_payload, open_caps, task_payload, operator_headers
):
    """Cancelling an executing task emits a task_cancel_requested audit event."""
    node_token = await enroll_and_get_token(client, enroll_payload, open_caps)
    op_headers = {"Authorization": f"Bearer {await get_operator_token(client)}"}

    resp = await client.post("/tasks", json=task_payload)
    task_id = resp.json()["task_id"]
    await claim_task(client, task_id, node_token)

    await client.post(f"/tasks/{task_id}/cancel", json={}, headers=op_headers)

    audit_resp = await client.get(
        "/audit/events",
        params={"resource_id": task_id},
        headers=operator_headers,
    )
    assert audit_resp.status_code == 200
    actions = [e["action"] for e in audit_resp.json()["events"]]
    assert "task_cancel_requested" in actions


@pytest.mark.asyncio
async def test_node_submits_cancelled_from_cancel_requested(
    client: AsyncClient, enroll_payload, open_caps, task_payload
):
    """Node acknowledging cancellation: cancel_requested → cancelled."""
    node_token = await enroll_and_get_token(client, enroll_payload, open_caps)
    op_headers = {"Authorization": f"Bearer {await get_operator_token(client)}"}

    resp = await client.post("/tasks", json=task_payload)
    task_id = resp.json()["task_id"]
    await claim_task(client, task_id, node_token)

    # Move to cancel_requested
    await client.post(f"/tasks/{task_id}/cancel", json={}, headers=op_headers)

    # Node submits cancelled result
    result_resp = await client.post(
        f"/tasks/{task_id}/result",
        json={"status": "cancelled", "artifacts": [], "error": None},
        headers={"Authorization": f"Bearer {node_token}"},
    )
    assert result_resp.status_code == 200, result_resp.text
    assert result_resp.json()["status"] == "cancelled"


@pytest.mark.asyncio
async def test_node_submits_completed_from_cancel_requested_race(
    client: AsyncClient, enroll_payload, open_caps, task_payload
):
    """Race: node finishes before noticing cancel — cancel_requested → completed accepted."""
    node_token = await enroll_and_get_token(client, enroll_payload, open_caps)
    op_headers = {"Authorization": f"Bearer {await get_operator_token(client)}"}

    resp = await client.post("/tasks", json=task_payload)
    task_id = resp.json()["task_id"]
    await claim_task(client, task_id, node_token)

    await client.post(f"/tasks/{task_id}/cancel", json={}, headers=op_headers)

    # Node submits completed despite cancel (finished before noticing)
    result_resp = await client.post(
        f"/tasks/{task_id}/result",
        json={"status": "completed", "artifacts": [], "error": None},
        headers={"Authorization": f"Bearer {node_token}"},
    )
    assert result_resp.status_code == 200, result_resp.text
    assert result_resp.json()["status"] == "completed"


@pytest.mark.asyncio
async def test_node_submits_failed_from_cancel_requested_race(
    client: AsyncClient, enroll_payload, open_caps, task_payload
):
    """Race: node fails before noticing cancel — cancel_requested → failed accepted."""
    node_token = await enroll_and_get_token(client, enroll_payload, open_caps)
    op_headers = {"Authorization": f"Bearer {await get_operator_token(client)}"}

    resp = await client.post("/tasks", json=task_payload)
    task_id = resp.json()["task_id"]
    await claim_task(client, task_id, node_token)

    await client.post(f"/tasks/{task_id}/cancel", json={}, headers=op_headers)

    result_resp = await client.post(
        f"/tasks/{task_id}/result",
        json={
            "status": "failed",
            "artifacts": [],
            "error": {"code": "ADAPTER_ERR", "message": "Something went wrong"},
        },
        headers={"Authorization": f"Bearer {node_token}"},
    )
    assert result_resp.status_code == 200, result_resp.text
    assert result_resp.json()["status"] == "failed"


@pytest.mark.asyncio
async def test_node_cannot_submit_cancelled_from_executing(
    client: AsyncClient, enroll_payload, open_caps, task_payload
):
    """Node cannot submit cancelled directly from executing (must go through cancel_requested)."""
    node_token = await enroll_and_get_token(client, enroll_payload, open_caps)

    resp = await client.post("/tasks", json=task_payload)
    task_id = resp.json()["task_id"]
    await claim_task(client, task_id, node_token)

    # Attempt to submit cancelled without a prior cancel signal
    result_resp = await client.post(
        f"/tasks/{task_id}/result",
        json={"status": "cancelled", "artifacts": [], "error": None},
        headers={"Authorization": f"Bearer {node_token}"},
    )
    # Should fail — cancelled is not a valid result from executing state
    assert result_resp.status_code == 409, result_resp.text


@pytest.mark.asyncio
async def test_node_cannot_claim_cancel_requested_task(
    client: AsyncClient, enroll_payload, open_caps, task_payload
):
    """A second node cannot claim a task that is already in cancel_requested state."""
    node_token = await enroll_and_get_token(client, enroll_payload, open_caps)
    op_headers = {"Authorization": f"Bearer {await get_operator_token(client)}"}

    resp = await client.post("/tasks", json=task_payload)
    task_id = resp.json()["task_id"]
    await claim_task(client, task_id, node_token)

    await client.post(f"/tasks/{task_id}/cancel", json={}, headers=op_headers)

    # Try to re-claim (simulates a second node or stale poll)
    claim_resp = await client.post(
        f"/tasks/{task_id}/claim",
        headers={"Authorization": f"Bearer {node_token}"},
    )
    assert claim_resp.status_code == 409
