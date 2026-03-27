"""
AgentLink API — operator session + task cancellation tests (Milestone 7)

Tests:
  1. POST /operator/login with valid credentials returns a JWT token
  2. POST /operator/login with wrong api_key returns 401
  3. The returned token can be used to access operator-protected endpoints
  4. A node token cannot be used to access operator-protected endpoints
  5. POST /tasks/{id}/cancel (pending_approval → cancelled)
  6. POST /tasks/{id}/cancel (pending → cancelled)
  7. Cancel emits a task_cancelled audit event
  8. Cancel without operator auth returns 401
  9. Cancel a task in executing status returns 409

Run: pytest apps/api/tests/ -v
"""

import pytest
from httpx import AsyncClient


# ── Fixtures ──────────────────────────────────────────────────────────────────


@pytest.fixture
def enroll_payload() -> dict:
    return {
        "node_id": "operator-test-node",
        "device_name": "operator-test-machine",
        "platform": "linux",
        "hardware_profile": {},
        "privacy_mode": "internal",
        "installed_adapters": [],
        "version": "0.1.0",
        "public_key": "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAtest\n-----END PUBLIC KEY-----",
    }


@pytest.fixture
def open_agent_caps() -> dict:
    return {
        "capabilities": [],
        "agents": [
            {
                "agent_id": "op-test-open-agent",
                "node_id": "operator-test-node",
                "display_name": "Op Test Open Agent",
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
def gated_agent_caps() -> dict:
    return {
        "capabilities": [],
        "agents": [
            {
                "agent_id": "op-test-gated-agent",
                "node_id": "operator-test-node",
                "display_name": "Op Test Gated Agent",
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
def task_payload() -> dict:
    return {
        "task_type": "research",
        "payload": {"instruction": "Operator test task"},
        "requester_user_id": "test-user",
    }


# ── Helper ────────────────────────────────────────────────────────────────────


async def enroll_and_publish(client: AsyncClient, enroll: dict, caps: dict) -> str:
    resp = await client.post("/nodes/enroll", json=enroll)
    token = resp.json()["enrollment_token"]
    await client.post(
        f"/nodes/{enroll['node_id']}/capabilities",
        json=caps,
        headers={"Authorization": f"Bearer {token}"},
    )
    return token


# ── POST /operator/login ──────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_operator_login_returns_jwt(client: AsyncClient):
    """Valid credentials return a JWT token with operator_id and expires_at."""
    resp = await client.post(
        "/operator/login",
        json={"operator_id": "alice", "api_key": "dev-operator-key-change-in-production"},
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["operator_id"] == "alice"
    assert isinstance(data["token"], str)
    assert len(data["token"]) > 10
    assert "expires_at" in data


@pytest.mark.asyncio
async def test_operator_login_wrong_key_returns_401(client: AsyncClient):
    """Wrong api_key returns 401."""
    resp = await client.post(
        "/operator/login",
        json={"operator_id": "alice", "api_key": "wrong-key"},
    )
    assert resp.status_code == 401


@pytest.mark.asyncio
async def test_operator_token_grants_access_to_protected_endpoint(
    client: AsyncClient,
    enroll_payload: dict,
    open_agent_caps: dict,
):
    """Token from /operator/login can be used to access operator-protected endpoints."""
    await enroll_and_publish(client, enroll_payload, open_agent_caps)

    login_resp = await client.post(
        "/operator/login",
        json={"operator_id": "bob", "api_key": "dev-operator-key-change-in-production"},
    )
    token = login_resp.json()["token"]

    # Should be able to access pending-approval queue
    resp = await client.get(
        "/tasks/pending-approval",
        headers={"Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 200


@pytest.mark.asyncio
async def test_node_token_cannot_access_operator_endpoint(
    client: AsyncClient,
    enroll_payload: dict,
    open_agent_caps: dict,
):
    """A node JWT cannot be used in place of an operator session token."""
    node_token = await enroll_and_publish(client, enroll_payload, open_agent_caps)

    resp = await client.get(
        "/tasks/pending-approval",
        headers={"Authorization": f"Bearer {node_token}"},
    )
    # Node token has type "node_session", not "operator_session" → 401
    assert resp.status_code == 401


# ── Task cancellation ─────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_cancel_pending_approval_task(
    client: AsyncClient,
    operator_headers: dict,
    enroll_payload: dict,
    gated_agent_caps: dict,
    task_payload: dict,
):
    """Cancelling a pending_approval task transitions it to cancelled."""
    await enroll_and_publish(client, enroll_payload, gated_agent_caps)
    task = (await client.post("/tasks", json=task_payload)).json()
    task_id = task["task_id"]
    assert task["status"] == "pending_approval"

    resp = await client.post(
        f"/tasks/{task_id}/cancel",
        json={"reason": "No longer needed"},
        headers=operator_headers,
    )
    assert resp.status_code == 200
    ack = resp.json()
    assert ack["task_id"] == task_id
    assert ack["status"] == "cancelled"
    assert ack["reason"] == "No longer needed"

    # Verify persisted status
    task = (await client.get(f"/tasks/{task_id}")).json()
    assert task["status"] == "cancelled"
    assert task["error"]["code"] == "CANCELLED"


@pytest.mark.asyncio
async def test_cancel_pending_task(
    client: AsyncClient,
    operator_headers: dict,
    enroll_payload: dict,
    open_agent_caps: dict,
    task_payload: dict,
):
    """Cancelling a pending task transitions it to cancelled."""
    await enroll_and_publish(client, enroll_payload, open_agent_caps)
    task = (await client.post("/tasks", json=task_payload)).json()
    task_id = task["task_id"]
    assert task["status"] == "pending"

    resp = await client.post(
        f"/tasks/{task_id}/cancel",
        json={"reason": "Operator override"},
        headers=operator_headers,
    )
    assert resp.status_code == 200
    assert resp.json()["status"] == "cancelled"


@pytest.mark.asyncio
async def test_cancel_emits_audit_event(
    client: AsyncClient,
    operator_headers: dict,
    enroll_payload: dict,
    open_agent_caps: dict,
    task_payload: dict,
):
    """Cancelling a task emits a task_cancelled audit event."""
    await enroll_and_publish(client, enroll_payload, open_agent_caps)
    task = (await client.post("/tasks", json=task_payload)).json()
    task_id = task["task_id"]

    await client.post(
        f"/tasks/{task_id}/cancel",
        json={"reason": "Test cancellation"},
        headers=operator_headers,
    )

    events_resp = await client.get(
        f"/audit/events?resource_id={task_id}",
        headers=operator_headers,
    )
    events = events_resp.json()["events"]
    actions = [e["action"] for e in events]
    assert "task_cancelled" in actions

    cancel_evt = next(e for e in events if e["action"] == "task_cancelled")
    assert cancel_evt["actor_type"] == "operator"
    assert cancel_evt["actor_id"] == "test-operator"
    assert cancel_evt["outcome"] == "success"


@pytest.mark.asyncio
async def test_cancel_without_operator_auth_returns_403(
    client: AsyncClient,
    enroll_payload: dict,
    open_agent_caps: dict,
    task_payload: dict,
):
    """Cancelling without any auth header returns 403 (Bearer required)."""
    await enroll_and_publish(client, enroll_payload, open_agent_caps)
    task = (await client.post("/tasks", json=task_payload)).json()
    task_id = task["task_id"]

    resp = await client.post(f"/tasks/{task_id}/cancel", json={})
    assert resp.status_code == 403


@pytest.mark.asyncio
async def test_cancel_executing_task_returns_cancel_requested(
    client: AsyncClient,
    operator_headers: dict,
    enroll_payload: dict,
    open_agent_caps: dict,
    task_payload: dict,
):
    """Cancelling an executing task transitions it to cancel_requested (M10 in-flight cancel)."""
    node_token = await enroll_and_publish(client, enroll_payload, open_agent_caps)
    task = (await client.post("/tasks", json=task_payload)).json()
    task_id = task["task_id"]

    # Claim it so it's now executing
    await client.post(
        f"/tasks/{task_id}/claim",
        headers={"Authorization": f"Bearer {node_token}"},
    )

    resp = await client.post(
        f"/tasks/{task_id}/cancel",
        json={"reason": "Too late"},
        headers=operator_headers,
    )
    assert resp.status_code == 200
    assert resp.json()["status"] == "cancel_requested"


@pytest.mark.asyncio
async def test_cancel_nonexistent_task_returns_404(
    client: AsyncClient,
    operator_headers: dict,
):
    """Cancelling a non-existent task returns 404."""
    resp = await client.post(
        "/tasks/does-not-exist/cancel",
        json={},
        headers=operator_headers,
    )
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_cancel_uses_default_reason(
    client: AsyncClient,
    operator_headers: dict,
    enroll_payload: dict,
    open_agent_caps: dict,
    task_payload: dict,
):
    """Cancellation without a reason uses a sensible default."""
    await enroll_and_publish(client, enroll_payload, open_agent_caps)
    task = (await client.post("/tasks", json=task_payload)).json()
    task_id = task["task_id"]

    resp = await client.post(
        f"/tasks/{task_id}/cancel",
        json={},
        headers=operator_headers,
    )
    assert resp.status_code == 200
    ack = resp.json()
    assert ack["status"] == "cancelled"
    assert "operator" in ack["reason"].lower()
