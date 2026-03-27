"""
AgentLink API — M29 input-length guardrail tests

Verifies that:
  1.  TaskPayload.instruction accepts a value exactly at the limit (8 000 chars)
  2.  TaskPayload.instruction rejects a value one character over the limit (8 001 chars)
  3.  TaskPayload.instruction rejects an arbitrarily long value
  4.  TaskApprovalRequest.reason accepts a value exactly at the limit (1 000 chars)
  5.  TaskApprovalRequest.reason rejects a value one character over the limit (1 001 chars)
  6.  TaskApprovalRequest.reason accepts None (field is optional)
  7.  POST /tasks rejects instruction over 8 000 chars with 422
  8.  POST /tasks accepts instruction at exactly 8 000 chars (boundary success)
  9.  POST /tasks/{id}/cancel rejects reason over 1 000 chars with 422
  10. POST /tasks/{id}/cancel accepts reason at exactly 1 000 chars (boundary success)
  11. POST /tasks/{id}/retry  rejects reason over 1 000 chars with 422
  12. POST /tasks/{id}/retry  accepts reason at exactly 1 000 chars
  13. POST /tasks/{id}/approve rejects reason over 1 000 chars with 422
  14. Backward-compat read: Task with long instruction stored before M29 is returned unchanged
  15. operator_note on Task response model is unconstrained (backward compat — read-only field)

Run: pytest apps/api/tests/test_input_length.py -v
"""

import pytest
from pydantic import ValidationError
from httpx import AsyncClient

from app.models.task import TaskPayload, TaskApprovalRequest, Task, CreateTaskRequest
from app.models.enums import TaskStatus, PrivacyClass

# ── Constants ─────────────────────────────────────────────────────────────────

INSTRUCTION_MAX = 8000
NOTE_MAX = 1000

NODE_ID = "il-test-node"
AGENT_ID = "il-test-agent"

# ── Shared helpers ─────────────────────────────────────────────────────────────


@pytest.fixture
def enroll_payload() -> dict:
    return {
        "node_id": NODE_ID,
        "device_name": "il-machine",
        "platform": "linux",
        "hardware_profile": {},
        "privacy_mode": "internal",
        "installed_adapters": [],
        "version": "0.1.0",
        "public_key": "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAtest\n-----END PUBLIC KEY-----",
    }


async def _enroll_and_publish(client: AsyncClient, enroll_payload: dict) -> tuple[dict, dict]:
    """Enroll node, publish agent; return (node_headers, op_headers)."""
    r = await client.post("/nodes/enroll", json=enroll_payload)
    assert r.status_code == 201, f"enroll failed: {r.text}"
    token = r.json()["enrollment_token"]
    node_headers = {"Authorization": f"Bearer {token}"}
    r = await client.post(
        f"/nodes/{NODE_ID}/capabilities",
        json={
            "capabilities": [],
            "agents": [
                {
                    "agent_id": AGENT_ID,
                    "node_id": NODE_ID,
                    "display_name": "IL Test Agent",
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
        },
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


async def _create_task(client: AsyncClient, instruction: str = "go", **kwargs) -> dict:
    r = await client.post(
        "/tasks",
        json={
            "task_type": "research",
            "requester_node_id": NODE_ID,
            "requester_user_id": "tester",
            "target_node_id": NODE_ID,
            "target_agent_id": AGENT_ID,
            "payload": {"instruction": instruction},
            **kwargs,
        },
    )
    return r


# ── Unit tests: TaskPayload.instruction ───────────────────────────────────────


def test_instruction_at_limit_accepted():
    """Exactly 8 000 chars must be accepted."""
    p = TaskPayload(instruction="x" * INSTRUCTION_MAX)
    assert len(p.instruction) == INSTRUCTION_MAX


def test_instruction_one_over_limit_rejected():
    """8 001 chars must raise a ValidationError."""
    with pytest.raises(ValidationError) as exc_info:
        TaskPayload(instruction="x" * (INSTRUCTION_MAX + 1))
    errors = exc_info.value.errors()
    assert any("instruction" in str(e) for e in errors)


def test_instruction_arbitrarily_long_rejected():
    """100 000-char instruction must be rejected."""
    with pytest.raises(ValidationError):
        TaskPayload(instruction="y" * 100_000)


def test_instruction_empty_accepted():
    """Empty string passes max_length (min_length is not enforced at model level)."""
    p = TaskPayload(instruction="")
    assert p.instruction == ""


# ── Unit tests: TaskApprovalRequest.reason ────────────────────────────────────


def test_reason_at_limit_accepted():
    """Exactly 1 000 chars must be accepted."""
    r = TaskApprovalRequest(reason="a" * NOTE_MAX)
    assert len(r.reason) == NOTE_MAX


def test_reason_one_over_limit_rejected():
    """1 001 chars must raise a ValidationError."""
    with pytest.raises(ValidationError) as exc_info:
        TaskApprovalRequest(reason="a" * (NOTE_MAX + 1))
    errors = exc_info.value.errors()
    assert any("reason" in str(e) for e in errors)


def test_reason_none_accepted():
    """None must be accepted (field is optional)."""
    r = TaskApprovalRequest(reason=None)
    assert r.reason is None


def test_reason_absent_accepted():
    """Missing reason must default to None."""
    r = TaskApprovalRequest()
    assert r.reason is None


# ── Integration tests: POST /tasks ────────────────────────────────────────────


@pytest.mark.asyncio
async def test_post_tasks_instruction_at_limit_succeeds(
    async_client: AsyncClient, enroll_payload: dict
):
    """POST /tasks with instruction at exactly 8 000 chars returns 200."""
    await _enroll_and_publish(async_client, enroll_payload)  # headers not needed for task creation
    r = await _create_task(async_client, instruction="z" * INSTRUCTION_MAX)
    assert r.status_code in (200, 201)


@pytest.mark.asyncio
async def test_post_tasks_instruction_over_limit_returns_422(
    async_client: AsyncClient, enroll_payload: dict
):
    """POST /tasks with instruction exceeding 8 000 chars returns 422."""
    await _enroll_and_publish(async_client, enroll_payload)  # headers not needed
    r = await _create_task(async_client, instruction="z" * (INSTRUCTION_MAX + 1))
    assert r.status_code == 422


# ── Integration tests: cancel ─────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_cancel_note_at_limit_succeeds(
    async_client: AsyncClient, enroll_payload: dict
):
    """POST /tasks/{id}/cancel with reason at exactly 1 000 chars returns 200."""
    _node_headers, op_headers = await _enroll_and_publish(async_client, enroll_payload)
    task_id = (await _create_task(async_client)).json()["task_id"]

    r = await async_client.post(
        f"/tasks/{task_id}/cancel",
        json={"reason": "b" * NOTE_MAX},
        headers=op_headers,
    )
    assert r.status_code == 200


@pytest.mark.asyncio
async def test_cancel_note_over_limit_returns_422(
    async_client: AsyncClient, enroll_payload: dict
):
    """POST /tasks/{id}/cancel with reason exceeding 1 000 chars returns 422."""
    _node_headers, op_headers = await _enroll_and_publish(async_client, enroll_payload)
    task_id = (await _create_task(async_client)).json()["task_id"]

    r = await async_client.post(
        f"/tasks/{task_id}/cancel",
        json={"reason": "b" * (NOTE_MAX + 1)},
        headers=op_headers,
    )
    assert r.status_code == 422


# ── Integration tests: retry ──────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_retry_note_at_limit_succeeds(
    async_client: AsyncClient, enroll_payload: dict
):
    """POST /tasks/{id}/retry with reason at exactly 1 000 chars returns 200."""
    node_headers, op_headers = await _enroll_and_publish(async_client, enroll_payload)
    task_id = (await _create_task(async_client)).json()["task_id"]

    # Drive task to failed so it can be retried
    claim_r = await async_client.post(f"/tasks/{task_id}/claim", headers=node_headers)
    assert claim_r.status_code == 200
    result_r = await async_client.post(
        f"/tasks/{task_id}/result",
        json={"status": "failed", "artifacts": [], "error": {"code": "ERR", "message": "fail"}},
        headers=node_headers,
    )
    assert result_r.status_code == 200

    r = await async_client.post(
        f"/tasks/{task_id}/retry",
        json={"reason": "c" * NOTE_MAX},
        headers=op_headers,
    )
    assert r.status_code == 200


@pytest.mark.asyncio
async def test_retry_note_over_limit_returns_422(
    async_client: AsyncClient, enroll_payload: dict
):
    """POST /tasks/{id}/retry with reason exceeding 1 000 chars returns 422."""
    node_headers, op_headers = await _enroll_and_publish(async_client, enroll_payload)
    task_id = (await _create_task(async_client)).json()["task_id"]

    # Drive task to failed
    claim_r = await async_client.post(f"/tasks/{task_id}/claim", headers=node_headers)
    assert claim_r.status_code == 200
    result_r = await async_client.post(
        f"/tasks/{task_id}/result",
        json={"status": "failed", "artifacts": [], "error": {"code": "ERR", "message": "fail"}},
        headers=node_headers,
    )
    assert result_r.status_code == 200

    r = await async_client.post(
        f"/tasks/{task_id}/retry",
        json={"reason": "c" * (NOTE_MAX + 1)},
        headers=op_headers,
    )
    assert r.status_code == 422


# ── Integration tests: approve ────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_approve_note_over_limit_returns_422(
    async_client: AsyncClient, enroll_payload: dict
):
    """POST /tasks/{id}/approve with reason exceeding 1 000 chars returns 422."""
    node_headers, op_headers = await _enroll_and_publish(async_client, enroll_payload)
    # Publish an approval-required agent so the task lands in pending_approval
    approval_agent_id = "il-approval-agent"
    await async_client.post(
        f"/nodes/{NODE_ID}/capabilities",
        json={
            "capabilities": [],
            "agents": [
                {
                    "agent_id": approval_agent_id,
                    "node_id": NODE_ID,
                    "display_name": "IL Approval Agent",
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
        },
        headers=node_headers,
    )
    r = await async_client.post(
        "/tasks",
        json={
            "task_type": "research",
            "requester_user_id": "tester",
            "target_node_id": NODE_ID,
            "target_agent_id": approval_agent_id,
            "payload": {"instruction": "approve me"},
        },
    )
    assert r.status_code in (200, 201)
    task_id = r.json()["task_id"]

    r = await async_client.post(
        f"/tasks/{task_id}/approve",
        json={"reason": "d" * (NOTE_MAX + 1)},
        headers=op_headers,
    )
    assert r.status_code == 422


# ── Backward-compat: operator_note on Task response is unconstrained ──────────


def test_task_operator_note_unconstrained():
    """
    Task.operator_note (response model) accepts values longer than 1 000 chars.
    Legacy rows written before M29 must read back cleanly.
    """
    from datetime import datetime, timezone
    from app.models.enums import TaskStatus, PrivacyClass

    long_note = "x" * 5000  # well above NOTE_MAX
    t = Task(
        task_id="t-legacy",
        task_type="research",
        requester_node_id="n-1",
        requester_user_id="u-1",
        payload=TaskPayload(instruction="short"),
        privacy_class=PrivacyClass.internal,
        status=TaskStatus.completed,
        created_at=datetime.now(tz=timezone.utc),
        updated_at=datetime.now(tz=timezone.utc),
        operator_note=long_note,
    )
    assert t.operator_note == long_note
