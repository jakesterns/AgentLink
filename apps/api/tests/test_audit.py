"""
AgentLink API — audit event tests (Milestone 6 / M7 auth update)

Tests the durable audit trail:
  1. Task creation emits a task_created audit event
  2. Task approval emits approval_granted
  3. Task rejection emits approval_denied
  4. Task claim emits task_claimed
  5. Task result (completed) emits task_completed
  6. Task result (failed) emits task_failed
  7. GET /audit/events returns all events newest-first (operator auth)
  8. GET /audit/events?resource_id=<task_id> filters to that task
  9. GET /audit/events?action=approval_granted filters by action
 10. Approve/reject without operator token returns 401
 11. Approve/reject with wrong operator token returns 401
 12. GET /audit/events without operator token returns 401

Run: pytest apps/api/tests/ -v
"""

import pytest
from httpx import AsyncClient


# ── Fixtures ──────────────────────────────────────────────────────────────────


@pytest.fixture
def enroll_payload() -> dict:
    return {
        "node_id": "audit-test-node",
        "device_name": "audit-test-machine",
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
                "agent_id": "audit-open-agent",
                "node_id": "audit-test-node",
                "display_name": "Audit Test Agent",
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
                "agent_id": "audit-gated-agent",
                "node_id": "audit-test-node",
                "display_name": "Audit Gated Agent",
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
        "payload": {"instruction": "Audit trail test task"},
        "requester_user_id": "test-user",
    }


# ── Helpers ───────────────────────────────────────────────────────────────────


async def enroll_and_publish(client: AsyncClient, enroll: dict, caps: dict) -> str:
    resp = await client.post("/nodes/enroll", json=enroll)
    token = resp.json()["enrollment_token"]
    await client.post(
        f"/nodes/{enroll['node_id']}/capabilities",
        json=caps,
        headers={"Authorization": f"Bearer {token}"},
    )
    return token


# ── Audit events are emitted on task_created ──────────────────────────────────


@pytest.mark.asyncio
async def test_task_created_emits_audit_event(
    client: AsyncClient,
    operator_headers: dict,
    enroll_payload: dict,
    open_agent_caps: dict,
    task_payload: dict,
):
    """Creating a task emits a task_created audit event."""
    await enroll_and_publish(client, enroll_payload, open_agent_caps)
    task = (await client.post("/tasks", json=task_payload)).json()
    task_id = task["task_id"]

    events_resp = await client.get(f"/audit/events?resource_id={task_id}", headers=operator_headers)
    assert events_resp.status_code == 200
    events = events_resp.json()["events"]
    assert len(events) == 1
    evt = events[0]
    assert evt["action"] == "task_created"
    assert evt["resource_id"] == task_id
    assert evt["resource_type"] == "task"
    assert evt["actor_id"] == "test-user"
    assert evt["actor_type"] == "user"
    assert evt["outcome"] == "success"
    assert evt["correlation_id"] == task_id


# ── Audit events on approval lifecycle ───────────────────────────────────────


@pytest.mark.asyncio
async def test_approve_emits_audit_event(
    client: AsyncClient,
    operator_headers: dict,
    enroll_payload: dict,
    gated_agent_caps: dict,
    task_payload: dict,
):
    """Approving a task emits an approval_granted audit event."""
    await enroll_and_publish(client, enroll_payload, gated_agent_caps)
    task = (await client.post("/tasks", json=task_payload)).json()
    task_id = task["task_id"]

    await client.post(
        f"/tasks/{task_id}/approve",
        json={"reason": "Looks good"},
        headers=operator_headers,
    )

    events_resp = await client.get(f"/audit/events?resource_id={task_id}", headers=operator_headers)
    events = events_resp.json()["events"]
    actions = [e["action"] for e in events]
    assert "approval_granted" in actions

    approve_evt = next(e for e in events if e["action"] == "approval_granted")
    assert approve_evt["actor_id"] == "test-operator"
    assert approve_evt["actor_type"] == "operator"
    assert approve_evt["outcome"] == "success"


@pytest.mark.asyncio
async def test_reject_emits_audit_event(
    client: AsyncClient,
    operator_headers: dict,
    enroll_payload: dict,
    gated_agent_caps: dict,
    task_payload: dict,
):
    """Rejecting a task emits an approval_denied audit event."""
    await enroll_and_publish(client, enroll_payload, gated_agent_caps)
    task = (await client.post("/tasks", json=task_payload)).json()
    task_id = task["task_id"]

    await client.post(
        f"/tasks/{task_id}/reject",
        json={"reason": "Not allowed"},
        headers=operator_headers,
    )

    events_resp = await client.get(f"/audit/events?resource_id={task_id}", headers=operator_headers)
    events = events_resp.json()["events"]
    actions = [e["action"] for e in events]
    assert "approval_denied" in actions

    deny_evt = next(e for e in events if e["action"] == "approval_denied")
    assert deny_evt["actor_type"] == "operator"
    assert deny_evt["actor_id"] == "test-operator"


# ── Audit events on claim + result ────────────────────────────────────────────


@pytest.mark.asyncio
async def test_claim_and_complete_emit_audit_events(
    client: AsyncClient,
    operator_headers: dict,
    enroll_payload: dict,
    open_agent_caps: dict,
    task_payload: dict,
):
    """Claiming and completing a task emit task_claimed and task_completed events."""
    node_token = await enroll_and_publish(client, enroll_payload, open_agent_caps)
    task = (await client.post("/tasks", json=task_payload)).json()
    task_id = task["task_id"]
    node_headers = {"Authorization": f"Bearer {node_token}"}

    # Claim
    await client.post(f"/tasks/{task_id}/claim", headers=node_headers)

    # Submit completed result
    await client.post(
        f"/tasks/{task_id}/result",
        json={"status": "completed", "artifacts": [], "error": None},
        headers=node_headers,
    )

    events_resp = await client.get(f"/audit/events?resource_id={task_id}", headers=operator_headers)
    events = events_resp.json()["events"]
    actions = [e["action"] for e in events]
    assert "task_created" in actions
    assert "task_claimed" in actions
    assert "task_completed" in actions


@pytest.mark.asyncio
async def test_failed_result_emits_task_failed(
    client: AsyncClient,
    operator_headers: dict,
    enroll_payload: dict,
    open_agent_caps: dict,
    task_payload: dict,
):
    """A failed result emits a task_failed event."""
    node_token = await enroll_and_publish(client, enroll_payload, open_agent_caps)
    task = (await client.post("/tasks", json=task_payload)).json()
    task_id = task["task_id"]
    node_headers = {"Authorization": f"Bearer {node_token}"}

    await client.post(f"/tasks/{task_id}/claim", headers=node_headers)
    await client.post(
        f"/tasks/{task_id}/result",
        json={
            "status": "failed",
            "artifacts": [],
            "error": {"code": "EXEC_ERROR", "message": "Something went wrong"},
        },
        headers=node_headers,
    )

    events_resp = await client.get(f"/audit/events?resource_id={task_id}", headers=operator_headers)
    events = events_resp.json()["events"]
    actions = [e["action"] for e in events]
    assert "task_failed" in actions


# ── GET /audit/events filters ─────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_list_audit_events_newest_first(
    client: AsyncClient,
    operator_headers: dict,
    enroll_payload: dict,
    open_agent_caps: dict,
):
    """GET /audit/events returns events newest-first."""
    await enroll_and_publish(client, enroll_payload, open_agent_caps)

    for i in range(3):
        await client.post("/tasks", json={
            "task_type": "research",
            "payload": {"instruction": f"Task {i}"},
        })

    events = (await client.get("/audit/events", headers=operator_headers)).json()["events"]
    # Events should be newest-first
    occurred_ats = [e["occurred_at"] for e in events]
    assert occurred_ats == sorted(occurred_ats, reverse=True)


@pytest.mark.asyncio
async def test_filter_audit_events_by_action(
    client: AsyncClient,
    operator_headers: dict,
    enroll_payload: dict,
    gated_agent_caps: dict,
    task_payload: dict,
):
    """Filtering by action returns only matching events."""
    await enroll_and_publish(client, enroll_payload, gated_agent_caps)
    task = (await client.post("/tasks", json=task_payload)).json()
    task_id = task["task_id"]

    await client.post(
        f"/tasks/{task_id}/approve",
        json={},
        headers=operator_headers,
    )

    events = (await client.get("/audit/events?action=approval_granted", headers=operator_headers)).json()["events"]
    assert all(e["action"] == "approval_granted" for e in events)
    assert any(e["resource_id"] == task_id for e in events)


# ── GET /audit/events auth guard ──────────────────────────────────────────────


@pytest.mark.asyncio
async def test_list_audit_events_requires_auth(client: AsyncClient):
    """GET /audit/events without any auth header returns 403 (Bearer required)."""
    response = await client.get("/audit/events")
    assert response.status_code == 403


# ── Operator auth guards on approve/reject ────────────────────────────────────


@pytest.mark.asyncio
async def test_approve_without_operator_token_returns_403(
    client: AsyncClient,
    enroll_payload: dict,
    gated_agent_caps: dict,
    task_payload: dict,
):
    """Approving without any auth header returns 403 (Bearer required)."""
    await enroll_and_publish(client, enroll_payload, gated_agent_caps)
    task = (await client.post("/tasks", json=task_payload)).json()
    task_id = task["task_id"]

    response = await client.post(f"/tasks/{task_id}/approve", json={})
    assert response.status_code == 403


@pytest.mark.asyncio
async def test_reject_without_operator_token_returns_403(
    client: AsyncClient,
    enroll_payload: dict,
    gated_agent_caps: dict,
    task_payload: dict,
):
    """Rejecting without any auth header returns 403 (Bearer required)."""
    await enroll_and_publish(client, enroll_payload, gated_agent_caps)
    task = (await client.post("/tasks", json=task_payload)).json()
    task_id = task["task_id"]

    response = await client.post(f"/tasks/{task_id}/reject", json={})
    assert response.status_code == 403


@pytest.mark.asyncio
async def test_approve_with_wrong_token_returns_401(
    client: AsyncClient,
    enroll_payload: dict,
    gated_agent_caps: dict,
    task_payload: dict,
):
    """Approving with a garbage Bearer token returns 401."""
    await enroll_and_publish(client, enroll_payload, gated_agent_caps)
    task = (await client.post("/tasks", json=task_payload)).json()
    task_id = task["task_id"]

    response = await client.post(
        f"/tasks/{task_id}/approve",
        json={},
        headers={"Authorization": "Bearer not-a-valid-jwt"},
    )
    assert response.status_code == 401
