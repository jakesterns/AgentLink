"""
AgentLink API — M27 server-side validation tests

Verifies that newly constrained fields reject invalid input values at
the Pydantic model boundary and via HTTP endpoints, while still
accepting all previously valid (and null/legacy) values.

Fields covered:
  Task.last_failure_class    — Literal["transient", "terminal"] | None
  Task.retry_origin          — Literal["automatic", "manual"] | None
  Artifact.storage_mode      — Literal["inline", "file", "expired"] | None
  AuditEvent.actor_type      — Literal["node", "user", "operator", "system"]
  AuditEvent.outcome         — Literal["success", "denied", "error"]
  AdapterStatusSummary.last_status — Literal["ok", "failed", "unknown"]
  AgentStatusSummary.status  — AgentStatus enum

Tests:
  1.  Task.last_failure_class: valid values accepted ("transient", "terminal", None)
  2.  Task.last_failure_class: invalid value rejected
  3.  Task.retry_origin: valid values accepted ("automatic", "manual", None)
  4.  Task.retry_origin: invalid value rejected
  5.  Artifact.storage_mode: valid values accepted ("inline", "file", "expired", None)
  6.  Artifact.storage_mode: invalid value rejected
  7.  AuditEvent.actor_type: valid values accepted
  8.  AuditEvent.actor_type: invalid value rejected
  9.  AuditEvent.outcome: valid values accepted
  10. AuditEvent.outcome: invalid value rejected
  11. AdapterStatusSummary.last_status: valid values accepted via heartbeat endpoint
  12. AdapterStatusSummary.last_status: invalid value rejected via heartbeat endpoint
  13. AgentStatusSummary.status: valid AgentStatus values accepted via heartbeat endpoint
  14. AgentStatusSummary.status: invalid status value rejected via heartbeat endpoint
  15. TaskResultRequest.failure_class already constrained — confirm legacy None still works
  16. End-to-end: task with last_failure_class="transient" readable from GET /tasks/{id}

Run: pytest apps/api/tests/test_validation.py -v
"""

import pytest
from pydantic import ValidationError
from httpx import AsyncClient
from datetime import datetime, timezone

from app.models.task import Task, Artifact, TaskResultRequest
from app.models.audit import AuditEvent
from app.models.node import AdapterStatusSummary, AgentStatusSummary
from app.models.enums import (
    TaskStatus, ArtifactType, PrivacyClass, AgentStatus, AuditAction,
)

# ── Shared helpers ────────────────────────────────────────────────────────────

NODE_ID = "val-test-node"
AGENT_ID = "val-agent-001"

_NOW = datetime.now(tz=timezone.utc)


def _minimal_task(**overrides) -> dict:
    """Build minimum valid kwargs for Task Pydantic model."""
    base = dict(
        task_id="t-001",
        task_type="test",
        requester_node_id="n-001",
        requester_user_id="user",
        payload={"instruction": "do it"},
        privacy_class=PrivacyClass.internal,
        priority=5,
        status=TaskStatus.pending,
        attempt_count=0,
        max_attempts=1,
        artifacts=[],
        created_at=_NOW,
        updated_at=_NOW,
    )
    base.update(overrides)
    return base


def _minimal_artifact(**overrides) -> dict:
    base = dict(
        artifact_id="a-001",
        task_id="t-001",
        produced_by_node_id="n-001",
        artifact_type=ArtifactType.text,
        privacy_class=PrivacyClass.internal,
        created_at=_NOW,
    )
    base.update(overrides)
    return base


def _minimal_audit_event(**overrides) -> dict:
    base = dict(
        event_id="e-001",
        action=AuditAction.task_created,
        node_id="n-001",
        actor_id="n-001",
        actor_type="node",
        outcome="success",
        occurred_at=_NOW,
    )
    base.update(overrides)
    return base


# ── Unit tests: Task.last_failure_class ──────────────────────────────────────


def test_task_last_failure_class_valid_transient():
    t = Task(**_minimal_task(last_failure_class="transient"))
    assert t.last_failure_class == "transient"


def test_task_last_failure_class_valid_terminal():
    t = Task(**_minimal_task(last_failure_class="terminal"))
    assert t.last_failure_class == "terminal"


def test_task_last_failure_class_valid_none():
    t = Task(**_minimal_task(last_failure_class=None))
    assert t.last_failure_class is None


def test_task_last_failure_class_invalid_rejects():
    with pytest.raises(ValidationError) as exc_info:
        Task(**_minimal_task(last_failure_class="unknown_class"))
    errors = exc_info.value.errors()
    assert any("last_failure_class" in str(e) for e in errors)


# ── Unit tests: Task.retry_origin ─────────────────────────────────────────────


def test_task_retry_origin_valid_automatic():
    t = Task(**_minimal_task(retry_origin="automatic"))
    assert t.retry_origin == "automatic"


def test_task_retry_origin_valid_manual():
    t = Task(**_minimal_task(retry_origin="manual"))
    assert t.retry_origin == "manual"


def test_task_retry_origin_valid_none():
    t = Task(**_minimal_task(retry_origin=None))
    assert t.retry_origin is None


def test_task_retry_origin_invalid_rejects():
    with pytest.raises(ValidationError) as exc_info:
        Task(**_minimal_task(retry_origin="system"))
    errors = exc_info.value.errors()
    assert any("retry_origin" in str(e) for e in errors)


# ── Unit tests: Artifact.storage_mode ────────────────────────────────────────


def test_artifact_storage_mode_valid_inline():
    a = Artifact(**_minimal_artifact(storage_mode="inline"))
    assert a.storage_mode == "inline"


def test_artifact_storage_mode_valid_file():
    a = Artifact(**_minimal_artifact(storage_mode="file"))
    assert a.storage_mode == "file"


def test_artifact_storage_mode_valid_expired():
    a = Artifact(**_minimal_artifact(storage_mode="expired"))
    assert a.storage_mode == "expired"


def test_artifact_storage_mode_valid_none():
    a = Artifact(**_minimal_artifact(storage_mode=None))
    assert a.storage_mode is None


def test_artifact_storage_mode_invalid_rejects():
    with pytest.raises(ValidationError) as exc_info:
        Artifact(**_minimal_artifact(storage_mode="s3"))
    errors = exc_info.value.errors()
    assert any("storage_mode" in str(e) for e in errors)


# ── Unit tests: AuditEvent.actor_type ────────────────────────────────────────


@pytest.mark.parametrize("actor_type", ["node", "user", "operator", "system"])
def test_audit_event_actor_type_valid(actor_type: str):
    e = AuditEvent(**_minimal_audit_event(actor_type=actor_type))
    assert e.actor_type == actor_type


def test_audit_event_actor_type_invalid_rejects():
    with pytest.raises(ValidationError) as exc_info:
        AuditEvent(**_minimal_audit_event(actor_type="service"))
    errors = exc_info.value.errors()
    assert any("actor_type" in str(e) for e in errors)


# ── Unit tests: AuditEvent.outcome ───────────────────────────────────────────


@pytest.mark.parametrize("outcome", ["success", "denied", "error"])
def test_audit_event_outcome_valid(outcome: str):
    e = AuditEvent(**_minimal_audit_event(outcome=outcome))
    assert e.outcome == outcome


def test_audit_event_outcome_invalid_rejects():
    with pytest.raises(ValidationError) as exc_info:
        AuditEvent(**_minimal_audit_event(outcome="failure"))
    errors = exc_info.value.errors()
    assert any("outcome" in str(e) for e in errors)


# ── Integration tests: AdapterStatusSummary.last_status via heartbeat ────────


@pytest.fixture
def enroll_payload() -> dict:
    return {
        "node_id": NODE_ID,
        "device_name": "val-machine",
        "platform": "linux",
        "hardware_profile": {},
        "privacy_mode": "internal",
        "installed_adapters": [],
        "version": "0.1.0",
        "public_key": "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAtest\n-----END PUBLIC KEY-----",
    }


async def _enroll(client: AsyncClient, enroll_payload: dict) -> str:
    """Enroll node and return its enrollment token."""
    r = await client.post("/nodes/enroll", json=enroll_payload)
    assert r.status_code == 201, f"enroll failed: {r.text}"
    return r.json()["enrollment_token"]


def _heartbeat_payload(adapter_last_status: str | None = None, agent_status: str | None = None) -> dict:
    payload: dict = {
        "node_id": NODE_ID,
        "status": "online",
        "agent_statuses": [],
        "metrics": {},
        "timestamp": _NOW.isoformat(),
        "version": "0.1.0",
    }
    if adapter_last_status is not None:
        payload["adapter_statuses"] = [
            {
                "adapter_type": "generic_rest",
                "agent_count": 1,
                "last_status": adapter_last_status,
            }
        ]
    if agent_status is not None:
        payload["agent_statuses"] = [
            {"agent_id": AGENT_ID, "status": agent_status}
        ]
    return payload


@pytest.mark.asyncio
@pytest.mark.parametrize("last_status", ["ok", "failed", "unknown"])
async def test_adapter_status_valid_last_status(
    async_client: AsyncClient, enroll_payload: dict, last_status: str
):
    token = await _enroll(async_client, enroll_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    r = await async_client.post(
        f"/nodes/{NODE_ID}/heartbeat",
        json=_heartbeat_payload(adapter_last_status=last_status),
        headers=node_headers,
    )
    assert r.status_code == 200


@pytest.mark.asyncio
async def test_adapter_status_invalid_last_status_rejected(
    async_client: AsyncClient, enroll_payload: dict
):
    token = await _enroll(async_client, enroll_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    r = await async_client.post(
        f"/nodes/{NODE_ID}/heartbeat",
        json=_heartbeat_payload(adapter_last_status="degraded"),  # invalid
        headers=node_headers,
    )
    assert r.status_code == 422


# ── Integration tests: AgentStatusSummary.status via heartbeat ───────────────


@pytest.mark.asyncio
@pytest.mark.parametrize("agent_status", ["available", "busy", "offline", "error"])
async def test_agent_status_valid_values(
    async_client: AsyncClient, enroll_payload: dict, agent_status: str
):
    token = await _enroll(async_client, enroll_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    r = await async_client.post(
        f"/nodes/{NODE_ID}/heartbeat",
        json=_heartbeat_payload(agent_status=agent_status),
        headers=node_headers,
    )
    assert r.status_code == 200


@pytest.mark.asyncio
async def test_agent_status_invalid_value_rejected(
    async_client: AsyncClient, enroll_payload: dict
):
    token = await _enroll(async_client, enroll_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    r = await async_client.post(
        f"/nodes/{NODE_ID}/heartbeat",
        json=_heartbeat_payload(agent_status="healthy"),  # invalid AgentStatus
        headers=node_headers,
    )
    assert r.status_code == 422


# ── Regression: TaskResultRequest.failure_class still accepts None ────────────


def test_task_result_request_failure_class_none_still_valid():
    """Omitting failure_class (None) must still be accepted — treated as terminal by the server."""
    req = TaskResultRequest(status=TaskStatus.failed, artifacts=[], failure_class=None)
    assert req.failure_class is None


def test_task_result_request_failure_class_invalid_rejects():
    with pytest.raises(ValidationError) as exc_info:
        TaskResultRequest(status=TaskStatus.failed, artifacts=[], failure_class="partial")
    errors = exc_info.value.errors()
    assert any("failure_class" in str(e) for e in errors)


# ── Integration: end-to-end task with constrained fields readable ─────────────


@pytest.mark.asyncio
async def test_task_with_constrained_fields_readable_end_to_end(
    async_client: AsyncClient, enroll_payload: dict
):
    """
    Create a task, let a node submit a transient failure and verify that
    the GET /tasks/{id} response correctly surfaces last_failure_class="transient"
    and retry_origin="automatic" (both now constrained fields).
    """
    # Enroll node + publish an agent
    token = await _enroll(async_client, enroll_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    r = await async_client.post(
        f"/nodes/{NODE_ID}/capabilities",
        json={
            "capabilities": [],
            "agents": [
                {
                    "agent_id": AGENT_ID,
                    "node_id": NODE_ID,
                    "display_name": "Val Agent",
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

    # Create retryable task
    r = await async_client.post(
        "/tasks",
        json={
            "task_type": "val_test",
            "requester_node_id": NODE_ID,
            "requester_user_id": "tester",
            "target_node_id": NODE_ID,
            "target_agent_id": AGENT_ID,
            "payload": {"instruction": "hi"},
            "max_attempts": 2,
        },
    )
    assert r.status_code in (200, 201), f"create task failed: {r.text}"
    task_id = r.json()["task_id"]

    # Claim + submit transient failure → automatic requeue
    r = await async_client.post(f"/tasks/{task_id}/claim", headers=node_headers)
    assert r.status_code == 200
    r = await async_client.post(
        f"/tasks/{task_id}/result",
        json={
            "status": "failed",
            "artifacts": [],
            "error": {"code": "TRANSIENT_TIMEOUT", "message": "timeout"},
            "failure_class": "transient",
        },
        headers=node_headers,
    )
    assert r.status_code == 200

    # GET task and verify constrained fields
    r = await async_client.get(f"/tasks/{task_id}")
    assert r.status_code == 200
    data = r.json()
    assert data["last_failure_class"] == "transient"   # constrained Literal field
    assert data["retry_origin"] == "automatic"          # constrained Literal field
    assert data["status"] == "pending"
