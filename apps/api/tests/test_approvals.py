"""
AgentLink API — approval gate tests (Milestone 5 / M7 auth update)

Tests the full approval lifecycle:
  1. Tasks targeting a requires_approval agent land in pending_approval
  2. Tasks targeting a non-approval agent land in pending (unchanged from M4)
  3. Approving moves pending_approval → pending (and node can then claim)
  4. Rejecting moves pending_approval → failed
  5. Nodes cannot claim pending_approval tasks
  6. Approving/rejecting tasks in the wrong state returns 409
  7. Approving/rejecting a nonexistent task returns 404
  8. GET /tasks/pending-approval returns only pending_approval tasks (operator auth)

Run: pytest apps/api/tests/ -v
"""

import pytest
from httpx import AsyncClient


# ── Fixtures ──────────────────────────────────────────────────────────────────


@pytest.fixture
def enroll_payload() -> dict:
    return {
        "node_id": "approval-test-node",
        "device_name": "approval-test-machine",
        "platform": "linux",
        "hardware_profile": {},
        "privacy_mode": "internal",
        "installed_adapters": [],
        "version": "0.1.0",
        "public_key": "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAtest\n-----END PUBLIC KEY-----",
    }


@pytest.fixture
def approval_agent_payload() -> dict:
    """Agent payload with requires_approval=True."""
    return {
        "capabilities": [],
        "agents": [
            {
                "agent_id": "approval-agent-001",
                "node_id": "approval-test-node",
                "display_name": "Gated Agent",
                "runtime_type": "generic_rest",
                "capabilities": [],
                "input_modes": ["text"],
                "output_modes": ["text"],
                "supported_task_categories": ["research"],
                "requires_approval": True,
                "status": "available",
            }
        ],
        "published_at": "2026-01-01T00:00:00Z",
    }


@pytest.fixture
def open_agent_payload() -> dict:
    """Agent payload with requires_approval=False (default)."""
    return {
        "capabilities": [],
        "agents": [
            {
                "agent_id": "open-agent-001",
                "node_id": "approval-test-node",
                "display_name": "Open Agent",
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


@pytest.fixture
def task_payload() -> dict:
    return {
        "task_type": "research",
        "payload": {"instruction": "Test the approval gate."},
    }


# ── Helper ────────────────────────────────────────────────────────────────────


async def enroll_and_publish(client: AsyncClient, enroll: dict, caps: dict) -> str:
    """Enroll a node and publish its capabilities. Returns the JWT token."""
    resp = await client.post("/nodes/enroll", json=enroll)
    token = resp.json()["enrollment_token"]
    await client.post(
        f"/nodes/{enroll['node_id']}/capabilities",
        json=caps,
        headers={"Authorization": f"Bearer {token}"},
    )
    return token


# ── Routing behaviour ─────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_task_with_approval_agent_goes_to_pending_approval(
    client: AsyncClient,
    enroll_payload: dict,
    approval_agent_payload: dict,
    task_payload: dict,
):
    """Task routed to a requires_approval agent lands in pending_approval."""
    await enroll_and_publish(client, enroll_payload, approval_agent_payload)

    response = await client.post("/tasks", json=task_payload)
    assert response.status_code == 201
    data = response.json()
    assert data["status"] == "pending_approval"
    assert data["policy_decision"] is not None
    assert data["policy_decision"]["effect"] == "require_approval"


@pytest.mark.asyncio
async def test_task_without_approval_agent_goes_to_pending(
    client: AsyncClient,
    enroll_payload: dict,
    open_agent_payload: dict,
    task_payload: dict,
):
    """Task routed to a non-gated agent lands in pending (unchanged from M4)."""
    await enroll_and_publish(client, enroll_payload, open_agent_payload)

    response = await client.post("/tasks", json=task_payload)
    assert response.status_code == 201
    data = response.json()
    assert data["status"] == "pending"
    assert data["policy_decision"]["effect"] == "allow"


# ── Approve ───────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_approve_pending_approval_task(
    client: AsyncClient,
    operator_headers: dict,
    enroll_payload: dict,
    approval_agent_payload: dict,
    task_payload: dict,
):
    """Approving a pending_approval task moves it to pending."""
    await enroll_and_publish(client, enroll_payload, approval_agent_payload)
    created = (await client.post("/tasks", json=task_payload)).json()
    task_id = created["task_id"]
    assert created["status"] == "pending_approval"

    response = await client.post(f"/tasks/{task_id}/approve", json={}, headers=operator_headers)
    assert response.status_code == 200
    ack = response.json()
    assert ack["task_id"] == task_id
    assert ack["status"] == "pending"

    # Verify GET /tasks/{id} reflects the new status
    task = (await client.get(f"/tasks/{task_id}")).json()
    assert task["status"] == "pending"


@pytest.mark.asyncio
async def test_approve_with_reason(
    client: AsyncClient,
    operator_headers: dict,
    enroll_payload: dict,
    approval_agent_payload: dict,
    task_payload: dict,
):
    """Approval reason is echoed in the response."""
    await enroll_and_publish(client, enroll_payload, approval_agent_payload)
    created = (await client.post("/tasks", json=task_payload)).json()
    task_id = created["task_id"]

    response = await client.post(
        f"/tasks/{task_id}/approve",
        json={"reason": "Approved for testing"},
        headers=operator_headers,
    )
    assert response.status_code == 200
    assert response.json()["reason"] == "Approved for testing"


# ── Reject ────────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_reject_pending_approval_task(
    client: AsyncClient,
    operator_headers: dict,
    enroll_payload: dict,
    approval_agent_payload: dict,
    task_payload: dict,
):
    """Rejecting a pending_approval task moves it to failed."""
    await enroll_and_publish(client, enroll_payload, approval_agent_payload)
    created = (await client.post("/tasks", json=task_payload)).json()
    task_id = created["task_id"]
    assert created["status"] == "pending_approval"

    response = await client.post(
        f"/tasks/{task_id}/reject",
        json={"reason": "Not appropriate for this environment"},
        headers=operator_headers,
    )
    assert response.status_code == 200
    ack = response.json()
    assert ack["status"] == "failed"
    assert ack["reason"] == "Not appropriate for this environment"

    # Verify GET /tasks/{id} reflects the failure
    task = (await client.get(f"/tasks/{task_id}")).json()
    assert task["status"] == "failed"
    assert task["error"]["code"] == "APPROVAL_REJECTED"


@pytest.mark.asyncio
async def test_reject_uses_default_reason_if_none_provided(
    client: AsyncClient,
    operator_headers: dict,
    enroll_payload: dict,
    approval_agent_payload: dict,
    task_payload: dict,
):
    """Rejection without a reason uses a default message."""
    await enroll_and_publish(client, enroll_payload, approval_agent_payload)
    created = (await client.post("/tasks", json=task_payload)).json()
    task_id = created["task_id"]

    response = await client.post(f"/tasks/{task_id}/reject", json={}, headers=operator_headers)
    assert response.status_code == 200
    ack = response.json()
    assert ack["status"] == "failed"
    assert "administrator" in ack["reason"].lower()


# ── Claim gate ────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_node_cannot_claim_pending_approval_task(
    client: AsyncClient,
    enroll_payload: dict,
    approval_agent_payload: dict,
    task_payload: dict,
):
    """A node cannot claim a task that is still in pending_approval status."""
    token = await enroll_and_publish(client, enroll_payload, approval_agent_payload)
    created = (await client.post("/tasks", json=task_payload)).json()
    task_id = created["task_id"]
    assert created["status"] == "pending_approval"

    response = await client.post(
        f"/tasks/{task_id}/claim",
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 409
    assert "pending_approval" in response.json()["detail"]


@pytest.mark.asyncio
async def test_node_can_claim_after_approval(
    client: AsyncClient,
    operator_headers: dict,
    enroll_payload: dict,
    approval_agent_payload: dict,
    task_payload: dict,
):
    """Node CAN claim a task once it has been approved (→ pending)."""
    token = await enroll_and_publish(client, enroll_payload, approval_agent_payload)
    created = (await client.post("/tasks", json=task_payload)).json()
    task_id = created["task_id"]

    # Approve first
    await client.post(f"/tasks/{task_id}/approve", json={}, headers=operator_headers)

    # Now claim should succeed
    response = await client.post(
        f"/tasks/{task_id}/claim",
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 200
    assert response.json()["status"] == "executing"


# ── Wrong-state guards ────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_approve_nonexistent_task(client: AsyncClient, operator_headers: dict):
    """Approving an unknown task returns 404."""
    response = await client.post(
        "/tasks/does-not-exist/approve", json={}, headers=operator_headers
    )
    assert response.status_code == 404


@pytest.mark.asyncio
async def test_reject_nonexistent_task(client: AsyncClient, operator_headers: dict):
    """Rejecting an unknown task returns 404."""
    response = await client.post(
        "/tasks/does-not-exist/reject", json={}, headers=operator_headers
    )
    assert response.status_code == 404


@pytest.mark.asyncio
async def test_approve_already_pending_task(
    client: AsyncClient,
    operator_headers: dict,
    enroll_payload: dict,
    open_agent_payload: dict,
    task_payload: dict,
):
    """Approving a task that is already in pending (not pending_approval) returns 409."""
    await enroll_and_publish(client, enroll_payload, open_agent_payload)
    created = (await client.post("/tasks", json=task_payload)).json()
    task_id = created["task_id"]
    assert created["status"] == "pending"

    response = await client.post(f"/tasks/{task_id}/approve", json={}, headers=operator_headers)
    assert response.status_code == 409


@pytest.mark.asyncio
async def test_double_approve(
    client: AsyncClient,
    operator_headers: dict,
    enroll_payload: dict,
    approval_agent_payload: dict,
    task_payload: dict,
):
    """Approving an already-approved (now pending) task returns 409."""
    await enroll_and_publish(client, enroll_payload, approval_agent_payload)
    created = (await client.post("/tasks", json=task_payload)).json()
    task_id = created["task_id"]

    await client.post(f"/tasks/{task_id}/approve", json={}, headers=operator_headers)  # first approve
    second = await client.post(f"/tasks/{task_id}/approve", json={}, headers=operator_headers)  # second should fail
    assert second.status_code == 409


# ── Pending-approval list endpoint ───────────────────────────────────────────


@pytest.mark.asyncio
async def test_list_pending_approval_tasks(
    client: AsyncClient,
    operator_headers: dict,
    enroll_payload: dict,
):
    """GET /tasks/pending-approval returns only pending_approval tasks (operator auth)."""
    both_agents_payload = {
        "capabilities": [],
        "agents": [
            {
                "agent_id": "approval-agent-001",
                "node_id": enroll_payload["node_id"],
                "display_name": "Gated Agent",
                "runtime_type": "generic_rest",
                "capabilities": [],
                "input_modes": ["text"],
                "output_modes": ["text"],
                "supported_task_categories": ["research"],
                "requires_approval": True,
                "status": "available",
            },
            {
                "agent_id": "open-agent-001",
                "node_id": enroll_payload["node_id"],
                "display_name": "Open Agent",
                "runtime_type": "generic_rest",
                "capabilities": [],
                "input_modes": ["text"],
                "output_modes": ["text"],
                "supported_task_categories": ["research"],
                "requires_approval": False,
                "status": "available",
            },
        ],
        "published_at": "2026-01-01T00:00:00Z",
    }
    await enroll_and_publish(client, enroll_payload, both_agents_payload)

    gated = (await client.post("/tasks", json={
        "task_type": "research",
        "target_agent_id": "approval-agent-001",
        "payload": {"instruction": "Gated task"},
    })).json()
    ungated = (await client.post("/tasks", json={
        "task_type": "research",
        "target_agent_id": "open-agent-001",
        "payload": {"instruction": "Ungated task"},
    })).json()

    assert gated["status"] == "pending_approval"
    assert ungated["status"] == "pending"

    response = await client.get("/tasks/pending-approval", headers=operator_headers)
    assert response.status_code == 200
    ids = [t["task_id"] for t in response.json()]
    assert gated["task_id"] in ids
    assert ungated["task_id"] not in ids


@pytest.mark.asyncio
async def test_list_pending_approval_requires_auth(client: AsyncClient):
    """GET /tasks/pending-approval without any auth header returns 403 (Bearer required)."""
    response = await client.get("/tasks/pending-approval")
    assert response.status_code == 403
