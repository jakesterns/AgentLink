"""
AgentLink API — single-task read path tests (M38)

Covers GET /tasks/{task_id} in depth:
  - All core task fields are present in the response
  - Failure / retry metadata is included on failed / retried tasks
  - Operator note is included when set
  - 404 on unknown task ID
  - Correct shape for tasks in various lifecycle states

Run: pytest apps/api/tests/test_task_detail.py -v
"""

import pytest
from httpx import AsyncClient


# ── Shared fixtures ────────────────────────────────────────────────────────────


@pytest.fixture
def node_id() -> str:
    return "detail-test-node"


@pytest.fixture
def enroll_payload(node_id: str) -> dict:
    return {
        "node_id": node_id,
        "device_name": "detail-test-machine",
        "platform": "linux",
        "hardware_profile": {},
        "privacy_mode": "internal",
        "installed_adapters": [],
        "version": "0.1.0",
        "public_key": "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAtest\n-----END PUBLIC KEY-----",
    }


@pytest.fixture
def agent_payload(node_id: str) -> dict:
    return {
        "capabilities": [],
        "agents": [
            {
                "agent_id": "detail-agent-001",
                "node_id": node_id,
                "display_name": "Detail Test Agent",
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
        "payload": {"instruction": "Find the capital of France."},
        "requester_user_id": "operator-alice",
        "max_attempts": 3,
    }


async def _enroll_and_publish(
    client: AsyncClient,
    enroll_payload: dict,
    agent_payload: dict,
    node_id: str,
) -> str:
    """Enroll a node and publish agents; return enrollment token."""
    resp = await client.post("/nodes/enroll", json=enroll_payload)
    token = resp.json()["enrollment_token"]
    await client.post(
        f"/nodes/{node_id}/capabilities",
        json=agent_payload,
        headers={"Authorization": f"Bearer {token}"},
    )
    return token


# ── Not-found behavior ────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_get_task_not_found_returns_404(client: AsyncClient):
    """Unknown task ID → 404 with descriptive detail."""
    resp = await client.get("/tasks/no-such-task-id")
    assert resp.status_code == 404
    body = resp.json()
    assert "detail" in body


@pytest.mark.asyncio
async def test_get_task_not_found_detail_mentions_id(client: AsyncClient):
    """404 detail message should reference the requested ID."""
    task_id = "definitely-does-not-exist"
    resp = await client.get(f"/tasks/{task_id}")
    assert resp.status_code == 404
    assert task_id in resp.json()["detail"]


# ── Core field contract ───────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_get_task_returns_core_fields(
    client: AsyncClient,
    enroll_payload: dict,
    agent_payload: dict,
    task_payload: dict,
    node_id: str,
):
    """GET /tasks/{id} returns all required core Task fields."""
    await _enroll_and_publish(client, enroll_payload, agent_payload, node_id)
    created = (await client.post("/tasks", json=task_payload)).json()
    task_id = created["task_id"]

    resp = await client.get(f"/tasks/{task_id}")
    assert resp.status_code == 200
    t = resp.json()

    # Identity fields
    assert t["task_id"] == task_id
    assert t["task_type"] == "research"
    assert t["requester_user_id"] == "operator-alice"

    # Status
    assert "status" in t
    assert t["status"] in ("pending", "routing")

    # Timestamps
    assert "created_at" in t
    assert "updated_at" in t

    # Retry limits from creation
    assert t["max_attempts"] == 3
    assert t.get("attempt_count", 0) == 0

    # Artifacts list present (empty at creation)
    assert isinstance(t["artifacts"], list)


@pytest.mark.asyncio
async def test_get_task_payload_included(
    client: AsyncClient,
    enroll_payload: dict,
    agent_payload: dict,
    task_payload: dict,
    node_id: str,
):
    """Payload (instruction) is included in the detail response."""
    await _enroll_and_publish(client, enroll_payload, agent_payload, node_id)
    created = (await client.post("/tasks", json=task_payload)).json()

    resp = await client.get(f"/tasks/{created['task_id']}")
    assert resp.status_code == 200
    t = resp.json()
    assert t["payload"]["instruction"] == "Find the capital of France."


@pytest.mark.asyncio
async def test_get_task_priority_and_privacy_included(
    client: AsyncClient,
    enroll_payload: dict,
    agent_payload: dict,
    node_id: str,
):
    """Priority and privacy_class are included in the detail response."""
    await _enroll_and_publish(client, enroll_payload, agent_payload, node_id)
    payload = {
        "task_type": "research",
        "payload": {"instruction": "test"},
        "priority": 8,
    }
    created = (await client.post("/tasks", json=payload)).json()

    resp = await client.get(f"/tasks/{created['task_id']}")
    t = resp.json()
    assert t["priority"] == 8
    assert "privacy_class" in t


# ── Failure / retry context ───────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_get_failed_task_includes_failure_fields(
    client: AsyncClient,
    enroll_payload: dict,
    agent_payload: dict,
    task_payload: dict,
    node_id: str,
):
    """A failed task exposes last_failure_class and error in the response."""
    token = await _enroll_and_publish(client, enroll_payload, agent_payload, node_id)
    created = (await client.post("/tasks", json=task_payload)).json()
    task_id = created["task_id"]

    # Claim then fail
    claim = await client.post(
        f"/tasks/{task_id}/claim",
        headers={"Authorization": f"Bearer {token}"},
    )
    assert claim.status_code == 200

    result = await client.post(
        f"/tasks/{task_id}/result",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "status": "failed",
            "artifacts": [],
            "error": {"code": "NETWORK_TIMEOUT", "message": "Connection timed out"},
            "failure_class": "transient",
        },
    )
    assert result.status_code in (200, 409)  # 409 if immediately requeued

    # Fetch and verify
    resp = await client.get(f"/tasks/{task_id}")
    assert resp.status_code == 200
    t = resp.json()

    # After transient failure with max_attempts=3, task may be requeued (pending)
    # or failed; either way the fields should be set.
    assert t["last_failure_class"] == "transient"
    assert t["attempt_count"] == 1


@pytest.mark.asyncio
async def test_get_terminal_failed_task_includes_error(
    client: AsyncClient,
    enroll_payload: dict,
    agent_payload: dict,
    node_id: str,
):
    """Terminal failure: error code/message present and status==failed."""
    token = await _enroll_and_publish(client, enroll_payload, agent_payload, node_id)
    task_p = {
        "task_type": "research",
        "payload": {"instruction": "test"},
        "max_attempts": 1,  # no retry
    }
    created = (await client.post("/tasks", json=task_p)).json()
    task_id = created["task_id"]

    await client.post(
        f"/tasks/{task_id}/claim",
        headers={"Authorization": f"Bearer {token}"},
    )
    await client.post(
        f"/tasks/{task_id}/result",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "status": "failed",
            "artifacts": [],
            "error": {"code": "INVALID_INPUT", "message": "Instruction too vague"},
            "failure_class": "terminal",
        },
    )

    resp = await client.get(f"/tasks/{task_id}")
    assert resp.status_code == 200
    t = resp.json()
    assert t["status"] == "failed"
    assert t["last_failure_class"] == "terminal"
    assert t["error"]["code"] == "INVALID_INPUT"
    assert t["error"]["message"] == "Instruction too vague"


@pytest.mark.asyncio
async def test_get_completed_task_has_no_failure_fields(
    client: AsyncClient,
    enroll_payload: dict,
    agent_payload: dict,
    task_payload: dict,
    node_id: str,
):
    """Completed task: status==completed, no error, failure_class absent or null."""
    token = await _enroll_and_publish(client, enroll_payload, agent_payload, node_id)
    created = (await client.post("/tasks", json=task_payload)).json()
    task_id = created["task_id"]

    await client.post(
        f"/tasks/{task_id}/claim",
        headers={"Authorization": f"Bearer {token}"},
    )
    await client.post(
        f"/tasks/{task_id}/result",
        headers={"Authorization": f"Bearer {token}"},
        json={"status": "completed", "artifacts": []},
    )

    resp = await client.get(f"/tasks/{task_id}")
    t = resp.json()
    assert t["status"] == "completed"
    assert t.get("error") is None
    assert t.get("last_failure_class") is None


# ── Retry provenance fields (M18/M19/M23/M24/M25) ────────────────────────────


@pytest.mark.asyncio
async def test_get_task_attempt_count_and_max_attempts_present(
    client: AsyncClient,
    enroll_payload: dict,
    agent_payload: dict,
    task_payload: dict,
    node_id: str,
):
    """attempt_count and max_attempts are always present in the response."""
    await _enroll_and_publish(client, enroll_payload, agent_payload, node_id)
    created = (await client.post("/tasks", json=task_payload)).json()

    resp = await client.get(f"/tasks/{created['task_id']}")
    t = resp.json()
    assert "attempt_count" in t
    assert "max_attempts" in t
    assert t["max_attempts"] == 3


@pytest.mark.asyncio
async def test_get_task_retry_origin_set_after_transient_failure(
    client: AsyncClient,
    enroll_payload: dict,
    agent_payload: dict,
    task_payload: dict,
    node_id: str,
):
    """After a transient failure with retries remaining, retry_origin=='automatic'."""
    token = await _enroll_and_publish(client, enroll_payload, agent_payload, node_id)
    created = (await client.post("/tasks", json=task_payload)).json()
    task_id = created["task_id"]

    await client.post(
        f"/tasks/{task_id}/claim",
        headers={"Authorization": f"Bearer {token}"},
    )
    await client.post(
        f"/tasks/{task_id}/result",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "status": "failed",
            "artifacts": [],
            "failure_class": "transient",
        },
    )

    resp = await client.get(f"/tasks/{task_id}")
    t = resp.json()
    # Task should be requeued (pending) with retry_origin="automatic"
    assert t["retry_origin"] == "automatic"
    assert t["attempt_count"] == 1


@pytest.mark.asyncio
async def test_get_task_operator_note_included_after_manual_retry(
    client: AsyncClient,
    enroll_payload: dict,
    agent_payload: dict,
    node_id: str,
):
    """operator_note is present in the response after a manual retry with a note."""
    token = await _enroll_and_publish(client, enroll_payload, agent_payload, node_id)
    task_p = {
        "task_type": "research",
        "payload": {"instruction": "test"},
        "max_attempts": 1,
    }
    created = (await client.post("/tasks", json=task_p)).json()
    task_id = created["task_id"]

    # Fail terminally
    await client.post(
        f"/tasks/{task_id}/claim",
        headers={"Authorization": f"Bearer {token}"},
    )
    await client.post(
        f"/tasks/{task_id}/result",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "status": "failed",
            "artifacts": [],
            "failure_class": "terminal",
        },
    )

    # Create operator session and manually retry with a note
    op_resp = await client.post(
        "/operators/sessions",
        json={"username": "admin", "password": "agentlink-admin-secret"},
    )
    if op_resp.status_code == 200:
        op_token = op_resp.json()["session_token"]
        await client.post(
            f"/tasks/{task_id}/retry",
            headers={"Authorization": f"Bearer {op_token}"},
            json={"reason": "Retrying after investigation — root cause fixed."},
        )
        resp = await client.get(f"/tasks/{task_id}")
        t = resp.json()
        assert t.get("operator_note") == "Retrying after investigation — root cause fixed."
        assert t["retry_origin"] == "manual"
    else:
        pytest.skip("Operator session endpoint not available in this test context")


# ── Response shape consistency ────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_get_task_response_shape_matches_list_response(
    client: AsyncClient,
    enroll_payload: dict,
    agent_payload: dict,
    task_payload: dict,
    node_id: str,
):
    """Single-task GET returns the same Task shape as items in GET /tasks list."""
    await _enroll_and_publish(client, enroll_payload, agent_payload, node_id)
    created = (await client.post("/tasks", json=task_payload)).json()
    task_id = created["task_id"]

    detail_resp = await client.get(f"/tasks/{task_id}")
    list_resp = await client.get("/tasks")

    assert detail_resp.status_code == 200
    assert list_resp.status_code == 200

    detail_task = detail_resp.json()
    list_task = next(
        (t for t in list_resp.json()["tasks"] if t["task_id"] == task_id), None
    )
    assert list_task is not None, "Task should appear in list"

    # Both should have the same core field set
    shared_fields = ["task_id", "task_type", "status", "created_at", "max_attempts"]
    for field in shared_fields:
        assert detail_task[field] == list_task[field], f"Mismatch on field: {field}"
